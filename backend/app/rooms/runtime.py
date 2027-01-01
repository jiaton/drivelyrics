"""Latest-value room fanout and one upstream consumer for each watched live host."""

import asyncio
import contextlib
import logging
import time
from dataclasses import dataclass
from functools import partial

from starlette.concurrency import run_in_threadpool

from app.core.nowplaying import DISCONNECTED, RESUBSCRIBE, NowPlaying
from app.lyrics.schemas import LyricsResponse
from app.rooms import lyrics, upstream
from app.rooms.admission import RoomEnded
from app.rooms.models import Room
from app.rooms.schemas import RoomAnchor, RoomLive, RoomPresentation, RoomSearch, RoomSnapshot, RoomTrack
from app.rooms.store import RoomStore, active, now_ms

MAX_GUESTS = 20
CHECK_SECONDS = 2
log = logging.getLogger(__name__)


class RoomFull(Exception):
    pass


@dataclass
class Guest:
    signal: asyncio.Event
    until_ms: int


class RoomRuntime:
    def __init__(self, row: Room, store: RoomStore, revision, host_offset_ms: int) -> None:
        self.row = row
        self.store = store
        self._revision = revision
        self.guests: dict[str, Guest] = {}
        self.payload: LyricsResponse | None = None
        self.snapshot = RoomSnapshot(
            revision=revision(), epoch=row.epoch, mode=row.mode, anchor=None, track=None,
            lyrics_revision=None, viewer_count=0, availability="waiting",
            alias=row.alias, host_offset_ms=host_offset_ms,
        )
        self.release: upstream.Release | None = None
        self.consume: asyncio.Task | None = None
        self.resolve: asyncio.Task | None = None
        self.override = None
        self._lyrics_key = None
        if row.search_anchor:
            self.set_anchor(RoomSearch.model_validate_json(row.search_anchor), None)

    async def host_offset(self, track: RoomTrack | None) -> int:
        """What guests add to the anchor: the owner's global timing, plus, for live lyrics,
        their own timing for the track being shown (as on the owner's lyrics screen).
        Search and Listen keep the global only: they show a search result, not a track
        the owner's per-song timing was set for."""
        track_id = track.id if track and self.row.mode == "live" else None
        return await run_in_threadpool(self.store.offset, self.row.owner_id, self.row.host_offset_ms, track_id)

    async def update_host_offset(self) -> None:
        row, track = self.row, self.snapshot.track
        offset = await self.host_offset(track)
        shown = self.snapshot.track
        # Something else shown by now brought its own offset; an ended room has none.
        if self.row is row and (shown and shown.id) == (track and track.id) and self.snapshot.availability != "ended":
            self.change(host_offset_ms=offset)

    def change(self, **fields) -> None:
        if all(getattr(self.snapshot, name) == value for name, value in fields.items()):
            return
        self.snapshot = self.snapshot.model_copy(update={"revision": self._revision(), **fields})
        for guest in self.guests.values():
            guest.signal.set()

    def set_payload(self, payload: LyricsResponse | None) -> None:
        self.payload = payload
        self.change(lyrics_revision=self._revision() if payload else None)

    def set_anchor(self, value: RoomSearch, payload: LyricsResponse | None) -> None:
        if value.anchor.valid_until_ms <= now_ms():
            self.clear()
            return
        self.change(anchor=value.anchor, track=value.track, availability="ready")
        if self.payload != payload:
            self.set_payload(payload)

    def clear(self) -> None:
        self.cancel_resolution()
        self.payload = None
        self.change(track=None, anchor=None, lyrics_revision=None, availability="waiting")

    def cancel_resolution(self) -> None:
        if self.resolve:
            self.resolve.cancel()
            self.resolve = None
        self._lyrics_key = None

    async def apply(self, row: Room, value: RoomPresentation, payload: LyricsResponse | None) -> None:
        switched = row.epoch != self.row.epoch
        self.row = row
        if switched:
            self.detach("switch")
            self.override = None
            self.clear()
        live_track = row.mode == "live" and self.snapshot.track is not None  # its own timing counts, too: below
        self.change(mode=row.mode, epoch=row.epoch, **({} if live_track else {"host_offset_ms": row.host_offset_ms}))
        if isinstance(value, RoomSearch):
            self.set_anchor(value, payload)
        if isinstance(value, RoomLive):
            if self.override != value.lyrics:
                self.override = value.lyrics
                self.cancel_resolution()
                self.set_payload(None)
            self.attach()
            self.resolve_live()
        if live_track:
            await self.update_host_offset()

    def attach(self) -> None:
        if not self.guests or self.row.mode != "live" or self.consume is not None:
            return
        self.consume = asyncio.create_task(self._consume(self.row.owner_id, self.row.live_source))

    def detach(self, stop: upstream.Stop) -> None:
        if self.release:
            self.release(stop)
            self.release = None
        if self.consume:
            self.consume.cancel()
            self.consume = None
        if self.row.mode == "live":
            self.cancel_resolution()

    def add_guest(self, tab: str, until_ms: int) -> Guest:
        existing = self.guests.get(tab)
        if existing is None and len(self.guests) >= MAX_GUESTS:
            raise RoomFull
        if existing:
            existing.signal.set()
        guest = self.guests[tab] = Guest(asyncio.Event(), until_ms)
        guest.signal.set()
        self.change(viewer_count=len(self.guests))
        self.attach()
        self.load_search()
        return guest

    def remove_guest(self, tab: str, guest: Guest) -> None:
        if self.guests.get(tab) is not guest:
            return
        del self.guests[tab]
        self.change(viewer_count=len(self.guests))
        if not self.guests:
            self.detach("now")  # guests alone never keep the user's source running

    def end(self) -> None:
        self.detach("now")
        self.clear()
        self.change(availability="ended", mode="waiting", alias=None, host_offset_ms=0, viewer_count=0)

    async def tick(self) -> None:
        now = now_ms()
        for tab, guest in list(self.guests.items()):
            if guest.until_ms <= now:
                self.remove_guest(tab, guest)
                guest.signal.set()
        anchor = self.snapshot.anchor
        if anchor and anchor.valid_until_ms <= now:
            self.clear()
        await self.update_host_offset()
        self.attach()
        self.resolve_live()
        self.load_search()

    async def _consume(self, owner_id: int, source: str) -> None:
        """The owner's source → this room, from subscribing to it until it ends."""
        try:
            attachment = await upstream.subscribe(owner_id, source)
            if attachment is None:  # not set up (any more); tick() tries again
                return
            queue, self.release = attachment
            while True:
                state = await queue.get()
                if state in (DISCONNECTED, RESUBSCRIBE):
                    if self.snapshot.anchor:
                        self.change(availability="stale")
                    break
                await self.on_frame(state)
        except Exception:
            log.exception("a room's live source failed")  # tick() attaches again
        finally:
            if self.consume is asyncio.current_task():
                if self.release:
                    self.release("grace")
                self.release = self.consume = None

    async def on_frame(self, frame: NowPlaying) -> None:
        stale = bool(frame.notice or frame.next_fetch_reason == "retry")
        if not frame.track_id or not frame.name or frame.progress_ms is None:
            if stale and self.snapshot.anchor:
                self.change(availability="stale")
            else:
                self.clear()
            return
        track = RoomTrack(id=frame.track_id, title=frame.name, artist=frame.artist or "", duration_ms=frame.duration_ms)
        changed = self.snapshot.track is None or self.snapshot.track.id != track.id
        # A new track brings its own timing with it, not 2 s later on the next tick.
        timing = {"host_offset_ms": await self.host_offset(track)} if changed else {}
        now = now_ms()
        at = int(frame.fetched_at * 1000)
        duration = frame.duration_ms
        position = max(0, frame.progress_ms)
        if duration is not None:
            position = min(duration, position)
        observed_at = int(frame.measured_at * 1000) if frame.measured_at is not None else at
        validity = observed_at + (45_000 if frame.source == "spotify" else 120_000)
        if frame.is_playing and duration:
            # Feed frames are sparse: keep following to the known end of the track.
            until_end = at + max(0, duration - position) + 2_000
            validity = min(observed_at + 600_000, until_end) if frame.source == "feed" else min(validity, until_end)
        if validity <= now:
            return
        if changed:
            self.cancel_resolution()
            self.set_payload(None)
        self.change(
            track=track, anchor=RoomAnchor(position_ms=position, at_ms=at, playing=frame.is_playing, valid_until_ms=validity),
            availability="stale" if stale else "ready",
            **timing,
        )
        self.resolve_live()

    def resolve_live(self) -> None:
        track = self.snapshot.track
        if not self.guests or self.row.mode != "live" or track is None:
            return
        override = self.override if self.override and self.override.track_id == track.id else None
        key = (track.id, override)
        if key == self._lyrics_key:
            return
        self._lyrics_key = key
        result = partial(lyrics.exact, self.row.owner_id, track, override.identity) if override else partial(lyrics.automatic, self.row.owner_id, track)
        self.start_resolution(result)

    def load_search(self) -> None:
        if self._lyrics_key is not None or self.payload or not self.snapshot.anchor or not self.row.search_anchor:
            return
        value = RoomSearch.model_validate_json(self.row.search_anchor)
        if value.lyrics is not None:
            self._lyrics_key = (value.track.id, value.lyrics)
            self.start_resolution(partial(lyrics.exact, self.row.owner_id, value.track, value.lyrics, search=True))

    def start_resolution(self, result) -> None:
        if self.resolve:
            self.resolve.cancel()

        async def run():
            try:
                payload = await result()
                if self.resolve is asyncio.current_task():
                    self.set_payload(payload)
            except (lyrics.ProviderUnavailable, lyrics.UnknownSource):
                if self.resolve is asyncio.current_task():
                    self._lyrics_key = None
            except Exception:
                log.error("Room lyrics resolution failed")
                if self.resolve is asyncio.current_task():
                    self._lyrics_key = None
            finally:
                if self.resolve is asyncio.current_task():
                    self.resolve = None

        self.resolve = asyncio.create_task(run())


class RoomRuntimes:
    def __init__(self, store: RoomStore) -> None:
        self.store = store
        self.rooms: dict[str, RoomRuntime] = {}
        self._last_revision = 0
        self._ended = 0  # how often a room, or all of an owner's, ended

    def revision(self) -> int:
        self._last_revision = max(self._last_revision + 1, time.time_ns() // 1000)
        return self._last_revision

    async def get(self, row: Room) -> RoomRuntime:
        """RoomEnded if it ended since `row` was read."""
        ended = None
        while row.id not in self.rooms:
            # Ending commits, then comes here (end): either this reads that the room is over,
            # or one ended meanwhile and this looks again.
            if ended == self._ended:
                self.rooms[row.id] = RoomRuntime(row, self.store, self.revision, offset)
                break
            ended = self._ended
            fresh = await run_in_threadpool(self.store.get, row.id)
            if not active(fresh, now_ms()):
                raise RoomEnded
            row = fresh
            offset = await run_in_threadpool(self.store.offset, row.owner_id, row.host_offset_ms)
        return self.rooms[row.id]

    def end(self, room_id: str) -> None:
        self._ended += 1
        runtime = self.rooms.pop(room_id, None)
        if runtime:
            runtime.end()

    def end_owner(self, owner_id: int) -> None:
        self._ended += 1
        for room_id, runtime in list(self.rooms.items()):
            if runtime.row.owner_id == owner_id:
                self.end(room_id)

    async def maintain(self) -> None:
        turns = 0
        while True:
            try:
                if turns % 30 == 0:
                    await run_in_threadpool(self.store.sweep)
                for room_id, runtime in list(self.rooms.items()):
                    await self._maintain_room(room_id, runtime)
            except Exception:
                log.exception("room maintenance failed; trying again")
            turns += 1
            await asyncio.sleep(CHECK_SECONDS)

    async def _maintain_room(self, room_id: str, runtime: RoomRuntime) -> None:
        row = await run_in_threadpool(self.store.get, room_id) if runtime.guests else runtime.row
        if self.rooms.get(room_id) is not runtime:  # ended meanwhile
            return
        if not active(row, now_ms()):
            self.end(room_id)
        elif runtime.guests:
            await runtime.tick()
        elif runtime.row.mode != "listen" or runtime.snapshot.anchor is None or runtime.snapshot.anchor.valid_until_ms <= now_ms():
            # Search is durable and idle live state is read from the shared registries.
            # Keep an explicitly published live identity until a new host selection.
            if runtime.override is None:
                runtime.cancel_resolution()
                self.rooms.pop(room_id, None)

    async def stop(self) -> None:
        tasks = [task for runtime in self.rooms.values() for task in (runtime.consume, runtime.resolve) if task]
        for runtime in self.rooms.values():
            runtime.detach("grace")
            runtime.cancel_resolution()
        for task in tasks:
            with contextlib.suppress(asyncio.CancelledError):
                await task
        self.rooms.clear()
