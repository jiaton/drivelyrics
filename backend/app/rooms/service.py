import asyncio
import weakref
from collections.abc import AsyncIterator

from starlette.concurrency import run_in_threadpool

from app.lyrics.schemas import LyricsResponse
from app.rooms import lyrics
from app.rooms.admission import RoomAdmission, RoomEnded, visitor
from app.rooms.models import Room
from app.rooms.runtime import RoomRuntimes
from app.rooms.schemas import (
    RoomFence, RoomHostStatus, RoomInvite, RoomLease, RoomLeaseRequest, RoomPresentationUpdate,
    RoomSearch, RoomSnapshot, RoomStart,
)
from app.rooms.security import code_hash, normalize
from app.rooms.store import Owner, RoomAbsent, RoomStore, now_ms, owns_lease


class LyricsSuperseded(Exception):
    """A guest asked for a lyrics revision the room has moved past."""


class RoomService:
    def __init__(self) -> None:
        self.store = RoomStore()
        self.runtime = RoomRuntimes(self.store)
        self.admission = RoomAdmission(self.store)
        # One write per owner at a time, so that what the database accepted last is also
        # what the runtime was told last.
        self._writing: weakref.WeakValueDictionary[int, asyncio.Lock] = weakref.WeakValueDictionary()

    def _writes_of(self, owner: Owner) -> asyncio.Lock:
        lock = self._writing.get(owner.id)
        if lock is None:
            lock = self._writing[owner.id] = asyncio.Lock()
        return lock

    def status(self, row: Room, owner: Owner, tab: str) -> RoomHostStatus:
        now = now_ms()
        lease = None
        if owns_lease(row, owner, tab, now):
            lease = RoomLease(generation=row.generation, sequence=row.sequence, expires_at_ms=row.lease_expires_ms)
        runtime = self.runtime.rooms.get(row.id)
        return RoomHostStatus(
            id=row.id, alias=row.alias, expires_at_ms=row.expires_at_ms,
            viewer_count=len(runtime.guests) if runtime else 0, mode=row.mode, epoch=row.epoch,
            code_version=row.code_version, lease=lease, can_resume=now >= row.lease_expires_ms,
            needs_listen_anchor=row.mode == "listen" and (
                runtime is None or runtime.snapshot.anchor is None or runtime.snapshot.anchor.valid_until_ms <= now
            ),
        )

    async def current(self, owner: Owner, tab: str) -> RoomHostStatus | None:
        row = await run_in_threadpool(self.store.current, owner)
        return self.status(row, owner, tab) if row else None

    def _write_limit(self, owner: Owner) -> None:
        self.admission.limit(self.admission.writes, owner.id, 60)

    async def create(self, owner: Owner, body: RoomStart) -> RoomInvite:
        self.admission.limit(self.admission.rotations, owner.id, 600)
        value, payload = body.presentation, None
        if isinstance(value, RoomSearch):
            value, payload = await lyrics.prepare(owner.id, value)
        async with self._writes_of(owner):
            row, code = await run_in_threadpool(self.store.create, owner, body.model_copy(update={"presentation": value}))
            await (await self.runtime.get(row)).apply(row, value, payload)
        return RoomInvite(room=self.status(row, owner, body.tab_id), code=code)

    async def lease(self, owner: Owner, body: RoomLeaseRequest) -> RoomHostStatus:
        self._write_limit(owner)
        return self.status(await run_in_threadpool(self.store.lease, owner, body), owner, body.tab_id)

    async def present(self, owner: Owner, body: RoomPresentationUpdate) -> RoomHostStatus:
        self._write_limit(owner)
        await run_in_threadpool(self.store.check_fence, owner, body)
        value, payload = body.presentation, None
        if isinstance(value, RoomSearch):
            value, payload = await lyrics.prepare(owner.id, value)
        async with self._writes_of(owner):
            row, _ = await run_in_threadpool(self.store.fence, owner, body, presentation=value)
            await (await self.runtime.get(row)).apply(row, value, payload)
        return self.status(row, owner, body.tab_id)

    async def qr_code(self, owner: Owner, code: str) -> str:
        self._write_limit(owner)
        row = await run_in_threadpool(self.store.current, owner)
        if row is None or code_hash(code) != row.invite_hash:
            raise RoomAbsent
        return normalize(code)

    async def rotate(self, owner: Owner, body: RoomFence) -> RoomInvite:
        self.admission.limit(self.admission.rotations, owner.id, 600)
        row, code = await run_in_threadpool(self.store.fence, owner, body, rotate=True)
        return RoomInvite(room=self.status(row, owner, body.tab_id), code=code)

    async def end(self, owner: Owner, body: RoomFence) -> None:
        self._write_limit(owner)
        async with self._writes_of(owner):
            row, _ = await run_in_threadpool(self.store.fence, owner, body, end=True)
            self.runtime.end(row.id)

    async def guest_room(self, token: str) -> Room:
        _, row = await self.admission.read(token)
        if row is None:
            raise RoomEnded
        return row

    async def guest_lyrics(self, token: str, revision: int) -> LyricsResponse:
        row = await self.guest_room(token)
        runtime = self.runtime.rooms.get(row.id)
        if runtime is None or runtime.snapshot.lyrics_revision != revision or runtime.payload is None:
            raise LyricsSuperseded
        anchor = runtime.snapshot.anchor
        if anchor and anchor.valid_until_ms <= now_ms():
            raise LyricsSuperseded
        return runtime.payload

    async def guest_stream(self, ip: str, token: str) -> AsyncIterator[dict]:
        """The guest's snapshot stream; checks run now, so a refusal is an HTTP error."""
        self.admission.limit(self.admission.reconnects, visitor(ip), 60)
        grant, row = await self.admission.read(token)
        if row is None:
            return self._terminal()
        try:
            runtime = await self.runtime.get(row)
        except RoomEnded:  # since its row was read
            return self._terminal()
        guest = runtime.add_guest(grant.tab_id, grant.until_ms)
        return self._guest_events(runtime, guest, grant.tab_id, grant.until_ms)

    async def _terminal(self) -> AsyncIterator[dict]:
        snapshot = RoomSnapshot(
            revision=self.runtime.revision(), epoch=0, mode="waiting", anchor=None, track=None, lyrics_revision=None,
            viewer_count=0, availability="ended", alias=None, host_offset_ms=0,
        )
        yield {"event": "snapshot", "data": snapshot.model_dump_json()}

    @staticmethod
    async def _guest_events(runtime, guest, tab: str, until_ms: int) -> AsyncIterator[dict]:
        try:
            previous = None
            while True:
                await guest.signal.wait()
                guest.signal.clear()
                snapshot = runtime.snapshot
                if snapshot.availability == "ended":
                    yield {"event": "snapshot", "data": snapshot.model_dump_json()}
                    return
                if runtime.guests.get(tab) is not guest or now_ms() >= until_ms:
                    return
                if previous != snapshot.revision:
                    previous = snapshot.revision
                    yield {"event": "snapshot", "data": snapshot.model_dump_json()}
        finally:
            runtime.remove_guest(tab, guest)
