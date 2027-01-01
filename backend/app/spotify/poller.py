"""Live now-playing from Spotify: one poller per user, only while someone watches,
plus the look-ahead that reads the user's queue once per track change."""

import asyncio
import contextlib
import logging
import time
from collections import Counter
from collections.abc import Awaitable, Callable
from dataclasses import dataclass

from starlette.concurrency import run_in_threadpool

from app.core.config import settings
from app.core.nowplaying import DISCONNECTED, RESUBSCRIBE, Broadcaster
from app.spotify.ports import QueuedTrack, SpotifyAuthError, SpotifyClientPort, SpotifyCredentials, SpotifyRateLimited
from app.spotify.service import SpotifyAccounts

log = logging.getLogger(__name__)

IDLE_POLL_SECONDS = 15.0  # slower cadence while nothing is playing
ERROR_BACKOFF_SECONDS = 15.0
REJECTED_RETRY_SECONDS = 2.0  # after Spotify refuses an unexpired access token
# A poller outlives its last viewer briefly, so a page reload or a car's flaky
# connection re-attaching doesn't restart polling from cold.
POLLER_GRACE_SECONDS = 60.0

# Look-ahead: what plays next is read from the user's queue once per track change (never
# on the 4 s poll), so its lyrics are resolved before it starts. At most one queue
# request per QUEUE_MIN_GAP_SECONDS (a burst of skips waits, the newest track wins);
# after a failure none for QUEUE_BACKOFF_SECONDS, doubling up to the max, and never
# sooner than a 429's Retry-After. A queue failure never touches the now-playing poll.
QUEUE_MIN_GAP_SECONDS = 10.0
QUEUE_BACKOFF_SECONDS = 60.0
QUEUE_BACKOFF_MAX_SECONDS = 1800.0
PREFETCH_NEXT_TRACKS = 1  # the steady state warms each track once either way; more only pays off when skipping fast

# (user id, the tracks coming up next) → resolve and cache their lyrics. Injected by the
# wiring so this domain doesn't know about lyrics.
Prefetch = Callable[[int, list[QueuedTrack]], Awaitable[None]]

# --- Live now-playing: one poller per user, only while someone watches -------------

@dataclass
class QueueGate:
    """When a user's queue may be read next. Kept by the registry per user, so a
    restarted poller can't skip a back-off its predecessor was in."""

    last_at: float = -1e9  # time.monotonic() of the last request
    blocked_until: float = 0.0
    failures: int = 0

    def ready_in(self, now: float) -> float:
        return max(0.0, self.blocked_until - now, self.last_at + QUEUE_MIN_GAP_SECONDS - now)

    def failed(self, now: float, retry_after: float | None = None) -> None:
        self.failures += 1
        backoff = min(QUEUE_BACKOFF_MAX_SECONDS, QUEUE_BACKOFF_SECONDS * 2 ** (self.failures - 1))
        self.blocked_until = now + max(backoff, retry_after or 0.0)


class UserPoller:
    def __init__(
        self,
        user_id: int,
        client: SpotifyClientPort,
        accounts: SpotifyAccounts,
        prefetch: Prefetch | None = None,
        gate: QueueGate | None = None,
        counters: Counter[str] | None = None,
    ) -> None:
        self.user_id = user_id
        self.broadcaster = Broadcaster()
        self.stop_when_unwatched = False
        self._client = client
        self._accounts = accounts
        self.task: asyncio.Task | None = None
        self._prefetch = prefetch
        self._gate = gate or QueueGate()
        self._counters = counters if counters is not None else Counter()
        self._last_track_id: str | None = None
        self._look_ahead_task: asyncio.Task | None = None  # waiting for / reading the queue
        self._warm_tasks: set[asyncio.Task] = set()  # lyrics lookups under way

    async def _access_token(self, creds: SpotifyCredentials) -> str | None:
        stored = await run_in_threadpool(self._accounts.load_token, self.user_id)
        if stored is None:
            return None
        access, refresh, expires_at = stored
        if expires_at - time.time() > 30:
            return access
        try:
            bundle = await self._client.refresh(creds, refresh)
        except SpotifyAuthError:
            # Revoked access, rotated secret, deleted app. Drop the token so the UI asks to
            # reconnect; should that fail, the next poller's refresh is refused again.
            log.warning("spotify refresh for user %s refused; dropping token", self.user_id)
            try:
                await run_in_threadpool(self._accounts.drop_token, self.user_id, refresh)
            except Exception:
                log.exception("dropping the token of user %s failed", self.user_id)
            return None
        await run_in_threadpool(self._accounts.refresh_token, self.user_id, refresh, bundle)
        return bundle.access_token

    async def run(self) -> None:
        try:
            await self._poll()
        finally:
            for task in [self._look_ahead_task, *self._warm_tasks]:
                if task is not None:
                    task.cancel()

    def _track_seen(self, track_id: str | None) -> None:
        """A new track (or the first one seen): read what comes after it, once."""
        if self._prefetch is None or not track_id or track_id == self._last_track_id:
            return
        self._last_track_id = track_id
        if self._look_ahead_task is not None:
            self._look_ahead_task.cancel()  # still waiting for the gate: the newer track wins
        self._look_ahead_task = asyncio.create_task(self._look_ahead(track_id))

    async def _look_ahead(self, track_id: str) -> None:
        await asyncio.sleep(self._gate.ready_in(time.monotonic()))
        stored = await run_in_threadpool(self._accounts.load_token, self.user_id)
        if stored is None or stored[2] - time.time() < 30:
            return  # refreshing is the poll's job; this track goes without
        self._gate.last_at = time.monotonic()
        self._counters["queue:requests"] += 1
        try:
            queue = await self._client.get_queue(stored[0])
        except SpotifyRateLimited as exc:
            self._counters["queue:rate_limited"] += 1
            self._gate.failed(time.monotonic(), exc.retry_after)
            log.warning("spotify queue for user %s rate limited (retry after %s)", self.user_id, exc.retry_after)
            return
        except Exception as exc:
            self._counters["queue:errors"] += 1
            self._gate.failed(time.monotonic())
            log.warning("spotify queue for user %s failed: %r", self.user_id, exc)
            return
        self._gate.failures = 0
        upcoming = [t for t in queue if t.track_id != track_id][:PREFETCH_NEXT_TRACKS]
        if upcoming and self._prefetch is not None:
            # Its own task: a newer track change must not abort a lookup that is
            # probably the very one the screen is about to wait for.
            task = asyncio.create_task(self._warm(upcoming))
            self._warm_tasks.add(task)
            task.add_done_callback(self._warm_tasks.discard)

    async def _warm(self, upcoming: list[QueuedTrack]) -> None:
        try:
            await self._prefetch(self.user_id, upcoming)
        except Exception:
            log.exception("prefetching lyrics for user %s failed", self.user_id)

    async def _poll(self) -> None:
        idle_since: float | None = None
        while True:
            if self.broadcaster.subscriber_count == 0:
                idle_since = idle_since or time.monotonic()
                if time.monotonic() - idle_since > POLLER_GRACE_SECONDS:
                    return
            else:
                idle_since = None
            try:
                creds = await run_in_threadpool(self._accounts.credentials, self.user_id)
                access_token = await self._access_token(creds) if creds else None
                if access_token is None:
                    self.broadcaster.publish(DISCONNECTED)
                    return
                try:
                    state = await self._client.get_currently_playing(access_token)
                except SpotifyAuthError:
                    # Access token refused before its expiry: force a refresh next turn.
                    # A refresh Spotify refuses too is final (_access_token).
                    await run_in_threadpool(self._accounts.expire_token, self.user_id)
                    await asyncio.sleep(REJECTED_RETRY_SECONDS)
                    continue
                if state is not None:
                    self.broadcaster.publish(state)
                    self._track_seen(state.track_id)
                await asyncio.sleep(settings.poll_interval_seconds if state and state.is_playing else IDLE_POLL_SECONDS)
            except asyncio.CancelledError:
                raise
            except Exception:
                # Transient Spotify/network hiccup — back off and keep polling.
                log.exception("now-playing poll failed for user %s", self.user_id)
                await asyncio.sleep(ERROR_BACKOFF_SECONDS)


class PollerRegistry:
    """User id → poller. A poller starts with its user's first open screen and stops
    POLLER_GRACE_SECONDS after the last one closes, so idle accounts cost nothing.
    Each user's polling counts against their own Spotify app's rate limit."""

    def __init__(self, client: SpotifyClientPort, accounts: SpotifyAccounts, prefetch: Prefetch | None = None) -> None:
        self._client = client
        self._accounts = accounts
        self._prefetch = prefetch
        self._pollers: dict[int, UserPoller] = {}
        self._gates: dict[int, QueueGate] = {}
        # Queue reads since process start (in memory), for the admin stats page.
        self.counters: Counter[str] = Counter()

    def subscribe(self, user_id: int) -> tuple[UserPoller, asyncio.Queue]:
        poller = self._pollers.get(user_id)
        if poller is None or poller.task is None or poller.task.done():
            gate = self._gates.setdefault(user_id, QueueGate())
            poller = UserPoller(user_id, self._client, self._accounts, self._prefetch, gate, self.counters)
            self._pollers[user_id] = poller
        queue = poller.broadcaster.subscribe()
        if poller.task is None:
            poller.task = asyncio.create_task(poller.run())
        return poller, queue

    def unsubscribe(self, poller: UserPoller, queue: asyncio.Queue, *, stop: str = "grace") -> None:
        """`stop` as in FeedRegistry.unsubscribe_screen: "grace", "now" or "switch"."""
        poller.broadcaster.unsubscribe(queue)
        poller.stop_when_unwatched |= stop == "switch"
        if (poller.stop_when_unwatched or stop == "now") and not poller.broadcaster.subscriber_count \
                and self._pollers.get(poller.user_id) is poller:
            self.restart(poller.user_id)

    def snapshot(self) -> list[tuple[int, int]]:
        """(user id, open screens) for every poller that is running right now."""
        return [(uid, p.broadcaster.subscriber_count) for uid, p in self._pollers.items() if p.task and not p.task.done()]

    def restart(self, user_id: int) -> None:
        """After the user (re)links Spotify or changes their app: open screens are
        reattached to a fresh poller on their next reconnect."""
        poller = self._pollers.pop(user_id, None)
        if poller and poller.task:
            poller.task.cancel()
        if poller:
            poller.broadcaster.publish(RESUBSCRIBE)

    async def stop_all(self) -> None:
        for poller in self._pollers.values():
            if poller.task:
                poller.task.cancel()
                with contextlib.suppress(asyncio.CancelledError, Exception):
                    await poller.task
        self._pollers.clear()
