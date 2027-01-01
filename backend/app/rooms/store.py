"""Durable room selector and controller authority. Each writer runs in one transaction.
All sync: RoomService, RoomRuntimes and RoomAdmission call it in worker threads."""

import time
from dataclasses import dataclass
from uuid import uuid4

from sqlalchemy import delete, update
from sqlmodel import Session, select

from app.auth.models import AuthSession
from app.core.db import engine
from app.preferences.models import UserPreferences
from app.preferences.service import track_offset
from app.rooms.models import Room
from app.rooms.schemas import RoomFence, RoomLeaseRequest, RoomLive, RoomPresentation, RoomSearch, RoomStart
from app.rooms.security import code_hash, new_code

ROOM_TTL_MS = 14 * 86_400_000
TOMBSTONE_MS = 14 * 86_400_000
LEASE_MS = 45_000


class RoomConflict(Exception):
    pass


class RoomAbsent(Exception):
    pass


class SessionRevoked(Exception):
    pass


@dataclass(frozen=True)
class Owner:
    id: int
    session: str


def now_ms() -> int:
    return time.time_ns() // 1_000_000


def active(row: Room | None, now: int) -> bool:
    return row is not None and row.ended_at_ms is None and now < row.expires_at_ms


def _current(db: Session, owner_id: int) -> Room | None:
    return db.exec(select(Room).where(Room.owner_id == owner_id, Room.ended_at_ms.is_(None))).one_or_none()


def _verify_session(db: Session, owner: Owner) -> None:
    row = db.get(AuthSession, owner.session)
    if row is None or row.user_id != owner.id:
        raise SessionRevoked


def owns_lease(row: Room, owner: Owner, tab_id: str, now: int) -> bool:
    return row.lease_session == owner.session and row.lease_tab == tab_id and now < row.lease_expires_ms


def _new_invite(db: Session) -> tuple[str, str]:
    while True:
        code = new_code()
        key = code_hash(code)
        if db.exec(select(Room.id).where(Room.invite_hash == key)).first() is None:
            return code, key


def _end(row: Room, now: int) -> None:
    row.ended_at_ms = now
    row.search_anchor = row.search_until_ms = row.live_source = None
    row.mode = "waiting"
    row.alias = None
    row.lease_session = row.lease_tab = ""


def _present(row: Room, value: RoomPresentation) -> None:
    source = value.source if isinstance(value, RoomLive) else None
    if row.mode != value.mode or row.live_source != source:
        row.epoch += 1
    row.mode, row.live_source = value.mode, source
    row.search_anchor = row.search_until_ms = None
    if isinstance(value, RoomSearch) and value.mode == "search":
        row.search_anchor = value.model_dump_json()
        row.search_until_ms = value.anchor.valid_until_ms


class RoomStore:
    def current(self, owner: Owner) -> Room | None:
        with Session(engine) as db:
            _verify_session(db, owner)
            row = _current(db, owner.id)
            return row if active(row, now_ms()) else None

    def get(self, room_id: str) -> Room | None:
        with Session(engine) as db:
            return db.get(Room, room_id)

    def lookup(self, key: str) -> Room | None:
        with Session(engine) as db:
            return db.exec(select(Room).where(Room.invite_hash == key)).one_or_none()

    def offset(self, owner_id: int, baseline: int = 0, track_id: str | None = None) -> int:
        """The owner's global timing, plus their own for one track (live lyrics)."""
        with Session(engine) as db:
            prefs = db.get(UserPreferences, owner_id)
            return (prefs.sync_offset_ms if prefs else baseline) + track_offset(db, owner_id, track_id)

    @staticmethod
    def _write() -> Session:
        return Session(engine.execution_options(sqlite_immediate=True), expire_on_commit=False)

    def create(self, owner: Owner, body: RoomStart) -> tuple[Room, str]:
        with self._write() as db:
            _verify_session(db, owner)
            now = now_ms()
            current = _current(db, owner.id)
            if active(current, now):
                raise RoomConflict
            if current:
                _end(current, current.expires_at_ms)
                db.flush()
            code, key = _new_invite(db)
            prefs = db.get(UserPreferences, owner.id)
            row = Room(
                id=uuid4().hex, owner_id=owner.id, invite_hash=key, created_at_ms=now,
                expires_at_ms=now + ROOM_TTL_MS, alias=(body.alias or "").strip() or None,
                lease_session=owner.session, lease_tab=body.tab_id, lease_expires_ms=now + LEASE_MS,
                host_offset_ms=prefs.sync_offset_ms if prefs else 0,
            )
            _present(row, body.presentation)
            db.add(row)
            db.commit()
            return row, code

    def _require(self, db: Session, owner: Owner) -> tuple[Room, int]:
        _verify_session(db, owner)
        row = _current(db, owner.id)
        now = now_ms()
        if not active(row, now):
            raise RoomAbsent
        return row, now

    def lease(self, owner: Owner, body: RoomLeaseRequest) -> Room:
        with self._write() as db:
            row, now = self._require(db, owner)
            same_tab = owns_lease(row, owner, body.tab_id, now)
            if body.generation is not None:
                # A renewal. The holding tab may renew a lease that ran out while it
                # couldn't reach us (a deploy outlasting the lease): unchanged generation
                # means nobody took over meanwhile — a takeover bumps it.
                holder = row.lease_session == owner.session and row.lease_tab == body.tab_id
                if not holder or row.generation != body.generation:
                    raise RoomConflict
            elif not same_tab:
                # A lease still running elsewhere is only taken by an explicit takeover
                # (a tap by the owner on one of their own signed-in screens).
                if now < row.lease_expires_ms and not body.takeover:
                    raise RoomConflict
                row.lease_session, row.lease_tab = owner.session, body.tab_id
                row.generation += 1
                row.sequence = 0
            row.lease_expires_ms = now + LEASE_MS
            db.commit()
            return row

    def check_fence(self, owner: Owner, body: RoomFence) -> Room:
        with Session(engine) as db:
            row, now = self._require(db, owner)
            self._verify_fence(row, now, owner, body)
            return row

    @staticmethod
    def _verify_fence(row: Room, now: int, owner: Owner, body: RoomFence) -> None:
        if not owns_lease(row, owner, body.tab_id, now) or row.generation != body.generation or body.sequence <= row.sequence:
            raise RoomConflict

    def fence(self, owner: Owner, body: RoomFence, *, presentation: RoomPresentation | None = None,
              rotate: bool = False, end: bool = False) -> tuple[Room, str | None]:
        with self._write() as db:
            row, now = self._require(db, owner)
            self._verify_fence(row, now, owner, body)
            row.sequence = body.sequence
            prefs = db.get(UserPreferences, owner.id)
            row.host_offset_ms = prefs.sync_offset_ms if prefs else row.host_offset_ms
            if presentation is not None:
                _present(row, presentation)
            code = None
            if rotate:
                code, row.invite_hash = _new_invite(db)
                row.code_version += 1
            if end:
                _end(row, now)
            db.commit()
            return row, code

    def sweep(self) -> None:
        now = now_ms()
        with self._write() as db:
            db.exec(update(Room).where(Room.ended_at_ms.is_(None), Room.expires_at_ms <= now).values(
                ended_at_ms=Room.expires_at_ms, search_anchor=None, search_until_ms=None, live_source=None,
                mode="waiting", alias=None, lease_session="", lease_tab="",
            ))
            db.exec(update(Room).where(Room.search_until_ms <= now).values(search_anchor=None, search_until_ms=None))
            db.exec(delete(Room).where(Room.ended_at_ms <= now - TOMBSTONE_MS))
            db.commit()
