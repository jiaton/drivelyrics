"""The now-playing feed at run time: one UserFeed per user holding what they last
pushed, the screens watching it, the event-stream connections of their side, and — while
a screen is open — a scheduler deciding when to ask for the next update (schedule.py).

Stop reasons are kept apart (template rule for background work): the scheduler ends
because nobody watches any more, because the user's feed was turned off or replaced,
because it crashed, or because the server is shutting down."""

import asyncio
import collections
import contextlib
import logging
import secrets
import time
from collections import Counter
from enum import Enum
from dataclasses import dataclass
from typing import Literal

from sqlalchemy.exc import OperationalError
from starlette.concurrency import run_in_threadpool

from app.core.nowplaying import RESUBSCRIBE, Broadcaster, NowPlaying
from app.feed import dispatch, schedule
from app.feed.limits import burst_for
from app.feed.models import FeedSettings
from app.feed.ports import WebhookSenderPort
from app.feed.schedule import FIRST_RETRY_MS, RESPONSE_TIMEOUT_MS, Plan, Track, plan_next
from app.feed.schemas import EventLog, FeedPush, FeedPushAck, FeedStatusResponse, FetchEvent, FetchReason, PingEvent, PushLog, StopEvent
from app.feed.store import FeedStore, Webhook, month_of, webhook_of
from app.lyrics.matching import text_track_id as track_key

log = logging.getLogger(__name__)

GRACE_MS = 60_000  # like the Spotify poller: outlive the last screen briefly (reloads)
TICK_MS = 5_000  # the loop re-checks at least this often (watchers, timeouts)
REFRESH_DEBOUNCE_MS = 1_500  # several taps (or skips then a tap) become one fetch
REFRESH_MIN_INTERVAL_MS = 5_000
RECEIVER_LIMIT = 3  # event-stream connections per user
RECEIVER_QUEUE = 8
STALE_TRACK_MS = 10 * 60_000  # a track pushed longer ago than this isn't shown on (re)open
OVERRUN_MS = 20_000  # past the track's end by this much with no update: show it stopped
CLOCK_TRUST_MS = 5 * 60_000  # a client's measured_at further off the server clock is ignored
WEBHOOK_PAUSE_AFTER = 10  # consecutive failures
# A scheduler started by a room's guests (no screen of the user's own open) asks for an
# "opened" fetch only if the last one is older than this: guests joining and leaving
# must not run up the user's bill (at most 6 such fetches an hour).
ROOM_OPEN_GAP_MS = 10 * 60_000
Release = Literal["grace", "now", "switch"]


class StopReason(str, Enum):
    UNWATCHED = "unwatched"
    SWITCHED = "switched"
    DISABLED = "disabled"
    CRASHED = "crashed"
    SHUTDOWN = "shutdown"


class RefreshRefused(Exception):
    def __init__(self, reason: str) -> None:  # "too_soon" | "hourly" | "monthly"
        super().__init__(reason)
        self.reason = reason


class AccountGone(Exception):
    """The account was deleted while a request of its was under way."""


class TooManyReceivers(Exception):
    pass


def _now_ms() -> float:
    return time.time() * 1000


@dataclass
class Stored:
    """What a UserFeed starts from, read in a worker thread before it is made."""

    settings: FeedSettings
    last_attempt_ms: float

    @classmethod
    def load(cls, store: FeedStore, user_id: int) -> "Stored":
        return cls(store.settings(user_id), dispatch.last_attempt(user_id))


async def _to_the_end(func, *args, **kwargs):
    """`func` in a worker thread. If this task is cancelled meanwhile, the thread still
    runs to its end and only then is the cancellation raised, so what follows can undo it."""
    running = asyncio.ensure_future(run_in_threadpool(func, *args, **kwargs))
    try:
        return await asyncio.shield(running)
    except asyncio.CancelledError:
        await asyncio.wait([running])
        if not running.cancelled() and running.exception() is not None:
            log.warning("%s failed while its caller was cancelled: %r", func.__name__, running.exception())
        raise


class UserFeed:
    """Lives on the event loop; its DB reads and writes go through worker threads. The
    user's settings are kept in memory (FeedRegistry.reload after every change), because
    the plan — computed for every snapshot and turn of the scheduler — needs them."""

    def __init__(
        self, user_id: int, store: FeedStore, sender: WebhookSenderPort, counters: Counter[str], stored: Stored, clock=_now_ms
    ) -> None:
        self.user_id = user_id
        self.screens = Broadcaster()
        self.stop_when_unwatched = False
        self.receivers: dict[asyncio.Queue, int] = {}  # event streams, and the token each came with
        self.track: Track | None = None
        self.task: asyncio.Task | None = None
        self.settings = stored.settings
        self.settings_lock = asyncio.Lock()  # one reload at a time, so the last one read is the newest
        self._store = store
        self._sender = sender
        self._counters = counters
        self._clock = clock
        self._wake = asyncio.Event()
        self._cancel_reason = StopReason.SHUTDOWN
        self._last_fetch_ms = stored.last_attempt_ms
        self._awaiting: tuple[str, float] | None = None  # (fetch id, sent at) until answered
        self._missed = 0  # unanswered fetches in a row: retry pacing and the status page
        # Started for a room's guests without a fetch: plan no retries until something
        # real happens (a push, a fetch, the user's own screen) — see _run.
        self._quiet = False
        self._soon: Plan | None = None  # a refresh, or a fetch for a newly connected receiver
        self._soon_over_budget = False
        self._last_refresh_request_ms = 0.0
        self._hour: collections.deque[float] = collections.deque()  # for the status page only
        self._blocked_until = 0.0
        self._webhook_failures = 0
        # Status, for the settings page.
        self.blocked = ""
        self.receiver_limited = ""  # the user's side's own limit, from its last push
        self.last_event: EventLog | None = None
        self.last_push: PushLog | None = None
        self.webhook_detail = ""
        self.stopped = ""

    # --- what screens see ---------------------------------------------------------

    @property
    def running(self) -> bool:
        return self.task is not None and not self.task.done() and not self.task.cancelling()

    @property
    def watching(self) -> bool:
        return self.running and self.screens.subscriber_count > 0

    def snapshot(self) -> NowPlaying:
        now = self._clock()
        track = self.track
        notice = self.blocked or (f"receiver_{self.receiver_limited}" if self.receiver_limited else "") or None
        next_in, next_reason = self.next_fetch(now)
        extra = {"source": "feed", "notice": notice, "next_fetch_in_ms": next_in, "next_fetch_reason": next_reason}
        if track is None or now - track.measured_ms > STALE_TRACK_MS:
            return NowPlaying(False, None, None, None, None, None, None, now / 1000, **extra)
        position = track.position_at(now)
        playing = track.playing
        if playing and track.duration_ms and position > track.duration_ms + OVERRUN_MS:
            playing, position = False, track.duration_ms  # the update it needed never came
        return NowPlaying(
            playing, track.key, track.title, track.artist, None, track.duration_ms, position, now / 1000,
            measured_at=track.measured_ms / 1000, **extra,
        )

    def next_fetch(self, now: float) -> tuple[int | None, str | None]:
        """What screens show about the next automatic fetch: in how many ms (relative to
        `now`, so no clocks are compared) and why; or no time and why there is none."""
        if self.blocked == "monthly":
            return None, "monthly"  # the 60 s re-check is internal, not a fetch
        if self.blocked == "hourly" and self._blocked_until > now:
            return int(self._blocked_until - now), "hourly"
        if not self.running:
            return 0, "opened"  # published just before the scheduler starts, with a fetch
        plan = self._plan(now)
        if plan is None:
            return (None, "paused") if self.track is not None and not self.track.playing else (None, None)
        return int(max(0, plan.at_ms - now)), plan.reason

    def _publish(self) -> None:
        self.screens.publish(self.snapshot())

    def subscribe_screen(self) -> asyncio.Queue:
        self.screens.publish(self.snapshot())  # fresh, not whatever was cached hours ago
        return self.screens.subscribe()

    # --- what the user's side sends -------------------------------------------------

    def on_push(self, push: FeedPush) -> FeedPushAck:
        now = self._clock()
        measured = now
        if push.measured_at is not None and abs(push.measured_at - now) <= CLOCK_TRUST_MS:
            measured = float(push.measured_at)
        key = track_key(push.title, push.artist) if push.title else (self.track.key if self.track else "")
        position = push.position_ms
        if position is None:  # same track: carry on from where it was; a new one starts at 0
            position = self.track.position_at(measured) if self.track and self.track.key == key else 0
        title = push.title or (self.track.title if self.track else None)
        artist = push.artist or (self.track.artist if self.track and not push.title else None)
        self.track = Track(key, title, artist, push.album, push.duration_ms, position, push.playing, push.source, measured)
        self.last_push = PushLog(at=now / 1000, playing=push.playing, title=title, artist=artist, source=push.source)
        self._awaiting = None
        self._missed = 0
        self._quiet = False
        self.receiver_limited = push.limited or ""
        self._counters["feed:pushes"] += 1
        self.screens.publish(self.snapshot())
        self._wake.set()
        plan = self._plan(now) if self.watching else None
        return FeedPushAck(watching=self.watching, next_fetch_in_ms=int(max(0, plan.at_ms - now)) if plan else None)

    def attach_receiver(self, token_id: int) -> asyncio.Queue:
        if len(self.receivers) >= RECEIVER_LIMIT:
            raise TooManyReceivers()
        queue: asyncio.Queue = asyncio.Queue(maxsize=RECEIVER_QUEUE)
        self.receivers[queue] = token_id
        return queue

    def receiver_ready(self) -> None:
        """A receiver (re)connected, its token checked: catch up if someone watches."""
        if self.watching:
            self._fetch_soon("opened", REFRESH_DEBOUNCE_MS)

    def detach_receiver(self, queue: asyncio.Queue) -> None:
        self.receivers.pop(queue, None)

    def close_receivers(self, token_id: int | None = None) -> None:
        """Ends the event streams opened with this token (None: all of them) at once:
        what they haven't sent yet is dropped, and nothing more is put in."""
        for queue in [q for q, opened_with in self.receivers.items() if token_id in (None, opened_with)]:
            del self.receivers[queue]
            while not queue.empty():
                queue.get_nowait()
            queue.put_nowait(None)

    async def request_refresh(self, confirm_over_budget: bool) -> None:
        now = self._clock()
        if now - self._last_refresh_request_ms < REFRESH_MIN_INTERVAL_MS and self._soon is None:
            raise RefreshRefused("too_soon")
        if await self.hour_left() < 1:
            raise RefreshRefused("hourly")
        if not confirm_over_budget and await self._over_budget(now):
            raise RefreshRefused("monthly")
        self._last_refresh_request_ms = now
        if confirm_over_budget and self.blocked == "monthly":
            self._blocked_until = 0
        self._soon_over_budget = self._soon_over_budget or confirm_over_budget
        self._fetch_soon("refresh", REFRESH_DEBOUNCE_MS)

    def settings_changed(self) -> None:
        self._blocked_until = 0.0
        self.blocked = ""
        self._publish()  # the plan may have changed (checks, limits)
        self._wake.set()

    @property
    def quiet(self) -> bool:
        return self._quiet

    def open_for_user(self) -> None:
        """A screen of the user's own joins a scheduler a room started quietly."""
        self._quiet = False
        # As a fresh start would: fetch, unless one went out just now. After a missed
        # one the retry plan (back now that it isn't quiet) is that fetch.
        if not self._missed and self._clock() >= self._last_fetch_ms + FIRST_RETRY_MS:
            self._fetch_soon("opened", 0)
        self._wake.set()

    async def ping(self) -> bool:
        delivered, _ = await self._deliver(PingEvent(id=secrets.token_urlsafe(8), at=int(self._clock())))
        return delivered

    # --- the scheduler ----------------------------------------------------------------

    def start(self, *, quiet_open: bool = False) -> None:
        self.stopped = ""
        self.task = asyncio.create_task(self._run(quiet_open))

    def cancel(self, reason: StopReason) -> None:
        if self.running:
            self._cancel_reason = reason
            self.task.cancel()

    async def _run(self, quiet_open: bool = False) -> None:
        reason = StopReason.CRASHED
        try:
            now = self._clock()
            if quiet_open and now < self._last_fetch_ms + ROOM_OPEN_GAP_MS:
                # Started for a room: no fetch for opening, and no retry of an older
                # unanswered one either (each guest's return would buy another).
                # It waits for the usual plan (the track's end) or a push. An old
                # unanswered fetch still counts as missed: the status page says so.
                if self._awaiting and now - self._awaiting[1] >= RESPONSE_TIMEOUT_MS:
                    self._missed += 1
                self._awaiting = None
                self._quiet = True
            elif self._last_fetch_ms and now < self._last_fetch_ms + FIRST_RETRY_MS:
                self._blocked_until = max(self._blocked_until, self._last_fetch_ms + FIRST_RETRY_MS)
                self._missed = max(self._missed, 1)
                self._publish()
            else:
                await self._fetch("opened", over_budget=False)
            idle_since: float | None = None
            while True:
                now = self._clock()
                if self.screens.subscriber_count == 0:
                    idle_since = idle_since or now
                    if now - idle_since > GRACE_MS:
                        reason = StopReason.UNWATCHED
                        await self._deliver(StopEvent(at=int(now)))
                        return
                else:
                    idle_since = None
                if self._awaiting and now - self._awaiting[1] >= RESPONSE_TIMEOUT_MS:
                    self._awaiting = None
                    self._missed += 1
                    self._publish()  # screens: "no answer, trying again in …"
                plan = self._plan(now)
                if plan is not None and plan.at_ms <= now:
                    soon = self._soon is not None and plan is self._soon
                    over_budget = soon and self._soon_over_budget
                    if soon:
                        self._soon, self._soon_over_budget = None, False
                    await self._fetch(plan.reason, over_budget=over_budget)
                    continue
                wait_ms = TICK_MS if plan is None else min(TICK_MS, plan.at_ms - now)
                self._wake.clear()
                with contextlib.suppress(TimeoutError):
                    await asyncio.wait_for(self._wake.wait(), wait_ms / 1000)
        except asyncio.CancelledError:
            reason = self._cancel_reason
            raise
        except Exception:
            log.exception("feed scheduler for user %s crashed", self.user_id)
        finally:
            if self.task is asyncio.current_task():
                self.stopped = reason.value
                self._soon = None
            if reason is StopReason.SWITCHED and self.task is asyncio.current_task():  # can't await here; receivers only
                self._emit_to_receivers("stop", StopEvent(at=int(self._clock())).model_dump_json())

    def _fetch_soon(self, reason: FetchReason, delay_ms: float) -> None:
        at = max(self._clock() + delay_ms, self._last_fetch_ms + schedule.MIN_GAP_MS)
        if self._soon is None:  # a pending one keeps its time: that's the debounce
            self._soon = Plan(at, reason)
            self._publish()
        self._wake.set()

    def _plan(self, now: float) -> Plan | None:
        if self._blocked_until > now:
            return Plan(self._blocked_until, "retry")
        settings = self.settings
        missed = 0 if self._quiet else self._missed
        planned = plan_next(now, self.track, self._last_fetch_ms, missed, settings.skip_check_s, settings.paused_check_s)
        if self._soon is not None and (planned is None or self._soon.at_ms <= planned.at_ms):
            self._soon.at_ms = max(self._soon.at_ms, self._last_fetch_ms + schedule.MIN_GAP_MS)
            return self._soon
        return planned

    def _set_blocked(self, blocked: str) -> None:
        if blocked != self.blocked:
            self.blocked = blocked
            self._publish()  # screens say why nothing updates

    def _prune_hour(self, now: float) -> None:
        while self._hour and now - self._hour[0] >= 3_600_000:
            self._hour.popleft()

    async def _over_budget(self, now: float) -> bool:
        spent = await run_in_threadpool(self._store.fetches, self.user_id, month_of(now / 1000))
        return spent >= self.settings.monthly_budget

    async def _fetch(self, reason: FetchReason, over_budget: bool) -> None:
        now = self._clock()
        event = FetchEvent(id=secrets.token_urlsafe(8), reason=reason, at=int(now))
        month = month_of(now / 1000)
        try:
            blocked = await _to_the_end(dispatch.reserve, self.user_id, now, month, event.id, over_budget)
        except asyncio.CancelledError:  # stopped before anything went out
            await _to_the_end(dispatch.settle, self.user_id, month, event.id, refund=True)
            raise
        except OperationalError:  # the database stayed locked: nothing was sent or charged
            log.exception("could not reserve a fetch for user %s", self.user_id)
            blocked = dispatch.Block("retry", now + schedule.MIN_GAP_MS)
        if blocked:
            self._blocked_until = blocked.until_ms
            self.blocked = blocked.reason if blocked.reason != "retry" else ""
            self._publish()
            return
        self._blocked_until = 0
        self._set_blocked("")
        self._quiet = False  # a fetch went out: retry it as usual if unanswered
        self._last_fetch_ms = now
        # A receiver may push before the webhook returns.
        self._awaiting = (event.id, now)
        delivered, uncertain = await self._deliver(event)
        charged = delivered or uncertain
        try:
            await run_in_threadpool(dispatch.settle, self.user_id, month, event.id, refund=not charged)
        except OperationalError:  # as if interrupted: the charge stays
            log.exception("could not settle a fetch of user %s", self.user_id)
        self.last_event = EventLog(at=now / 1000, reason=reason, delivered=delivered)
        if charged:
            self._counters["feed:fetches"] += 1
            self._prune_hour(now)
            self._hour.append(now)
        elif self._awaiting and self._awaiting[0] == event.id:
            self._awaiting = None

    def _emit_to_receivers(self, event_type: str, body: str) -> int:
        for queue in self.receivers:
            if queue.full():
                queue.get_nowait()
            queue.put_nowait((event_type, body))
        return len(self.receivers)

    async def _deliver(self, event: FetchEvent | PingEvent | StopEvent) -> tuple[bool, bool]:
        body = event.model_dump_json()
        delivered = self._emit_to_receivers(event.type, body) > 0
        uncertain = False
        settings = self.settings
        webhook = webhook_of(settings)
        if webhook is not None and not webhook.paused:
            result = await self._sender.deliver(webhook.url, webhook.secret, body.encode(), event.type)
            uncertain = result.uncertain
            self.webhook_detail = result.detail
            if result.ok:
                self._webhook_failures = 0
                delivered = True
            else:
                self._webhook_failures += 1
                self._counters["feed:webhook_failures"] += 1
                if self._webhook_failures >= WEBHOOK_PAUSE_AFTER:
                    await self._pause_webhook(settings, result.detail)
        return delivered, uncertain

    async def _pause_webhook(self, failing: FeedSettings, detail: str) -> None:
        try:
            await run_in_threadpool(self._store.pause_webhook, failing)
            await self.reload_settings()
        except OperationalError:  # must not stop the scheduler; the next failure tries again
            log.exception("could not pause the webhook of user %s", self.user_id)
            return
        self.webhook_detail = f"paused after {WEBHOOK_PAUSE_AFTER} failures: {detail}"

    async def reload_settings(self) -> None:
        async with self.settings_lock:
            self.settings = await run_in_threadpool(self._store.settings, self.user_id)

    def webhook_state(self) -> tuple[str, str]:
        webhook: Webhook | None = webhook_of(self.settings)
        if webhook is None:
            return "off", ""
        if webhook.paused:
            return "paused", self.webhook_detail
        if not self.webhook_detail:
            return "unused", ""
        return ("ok" if self._webhook_failures == 0 else "failing"), self.webhook_detail

    def hour_fetches(self) -> int:
        self._prune_hour(self._clock())
        return len(self._hour)

    async def hour_left(self) -> int:
        return await run_in_threadpool(dispatch.available, self.user_id, self._clock(), self.settings.hourly_cap)

    @property
    def not_responding(self) -> bool:
        return self._missed > 0


async def feed_status(feed: UserFeed, store: FeedStore) -> FeedStatusResponse:
    now = time.time()
    enabled = await run_in_threadpool(store.has_tokens, feed.user_id)
    month_fetches = await run_in_threadpool(store.fetches, feed.user_id, month_of(now))
    hour_left = await feed.hour_left()
    settings = feed.settings
    webhook, webhook_detail = feed.webhook_state()
    return FeedStatusResponse(
        enabled=enabled,
        watching=feed.watching,
        receivers=len(feed.receivers),
        webhook=webhook,
        webhook_detail=webhook_detail,
        last_event=feed.last_event,
        last_push=feed.last_push,
        not_responding=feed.not_responding,
        blocked=feed.blocked,
        month=month_of(now),
        month_fetches=month_fetches,
        monthly_budget=settings.monthly_budget,
        hour_fetches=feed.hour_fetches(),
        hourly_cap=settings.hourly_cap,
        hour_burst=burst_for(settings.hourly_cap),
        hour_left=hour_left,
        receiver_limited=feed.receiver_limited,
        stopped=feed.stopped,
    )


class FeedRegistry:
    """User id → UserFeed. A feed object lives as long as the process (it holds what was
    last pushed); its scheduler runs only while one of the user's screens is open."""

    def __init__(self, store: FeedStore, sender: WebhookSenderPort) -> None:
        self.store = store
        self._sender = sender
        self._feeds: dict[int, UserFeed] = {}
        self._forgotten = 0  # how often forget() ran
        self.counters: Counter[str] = Counter()

    async def feed(self, user_id: int) -> UserFeed:
        feed = self._feeds.get(user_id)
        if feed is None:
            # An account deletion commits, then forgets: either this reads that the user is
            # gone, or it was forgotten meanwhile and this looks again.
            forgotten = None
            while forgotten != self._forgotten:
                forgotten = self._forgotten
                stored = await run_in_threadpool(Stored.load, self.store, user_id)
                if not await run_in_threadpool(self.store.user_exists, user_id):
                    raise AccountGone()
            feed = self._feeds.get(user_id)  # made by another request meanwhile?
            if feed is None:
                feed = self._feeds[user_id] = UserFeed(user_id, self.store, self._sender, self.counters, stored)
        return feed

    async def reload(self, user_id: int) -> UserFeed:
        """After the user's stored settings changed."""
        feed = await self.feed(user_id)
        await feed.reload_settings()
        return feed

    async def subscribe_screen(self, user_id: int, *, room: bool = False) -> tuple[UserFeed, asyncio.Queue]:
        """`room`: a room's guests are watching, not the user. A scheduler they start
        must not cost the user a fetch just for opening (guests come and go)."""
        feed = await self.feed(user_id)
        queue = feed.subscribe_screen()
        if not feed.running:
            feed.start(quiet_open=room)
        elif not room and feed.quiet:
            feed.open_for_user()  # the user's own screen gets its "opened" fetch after all
        return feed, queue

    def unsubscribe_screen(self, feed: UserFeed, queue: asyncio.Queue, *, stop: Release = "grace") -> None:
        """`stop`: "grace" keeps the scheduler for GRACE_MS in case a screen comes back;
        "now" stops it at once if nobody else watches; "switch" (the source changed)
        also stops it as soon as the last of the other screens leaves."""
        feed.screens.unsubscribe(queue)
        feed.stop_when_unwatched |= stop == "switch"
        if (feed.stop_when_unwatched or stop == "now") and not feed.screens.subscriber_count:
            feed.stop_when_unwatched = False
            feed.cancel(StopReason.SWITCHED)

    def resubscribe(self, user_id: int) -> None:
        """The user switched source: open screens reconnect (and get the other one)."""
        feed = self._feeds.get(user_id)
        if feed is not None:
            feed.screens.publish(RESUBSCRIBE)

    async def revoke_token(self, user_id: int, token_id: int) -> bool:
        """Deletes it first, then closes its streams: see the /v1/events route."""
        left = await run_in_threadpool(self.store.revoke_token, user_id, token_id)
        if left is None:
            return False
        feed = self._feeds.get(user_id)
        if feed is not None:
            feed.close_receivers(token_id)
        if not left:
            self.disable(user_id)  # nothing can push any more: screens fall back to Spotify
        return True

    def disable(self, user_id: int) -> None:
        """The feed was turned off (last token revoked, account deleted)."""
        feed = self._feeds.get(user_id)
        if feed is not None:
            feed.close_receivers()
            feed.cancel(StopReason.DISABLED)
            feed.screens.publish(RESUBSCRIBE)

    def forget(self, user_id: int) -> None:
        self._forgotten += 1
        self.disable(user_id)
        self._feeds.pop(user_id, None)

    def snapshot(self) -> list[tuple[int, int]]:
        return [(uid, f.screens.subscriber_count) for uid, f in self._feeds.items() if f.running]

    async def stop_all(self) -> None:
        for feed in self._feeds.values():
            if feed.running:
                feed.cancel(StopReason.SHUTDOWN)
                with contextlib.suppress(asyncio.CancelledError, Exception):
                    await feed.task
