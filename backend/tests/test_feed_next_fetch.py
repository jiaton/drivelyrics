"""What feed screens are told about the next fetch (snapshot.next_fetch_in_ms / _reason):
the scheduler's plan, mapped — and a fresh snapshot whenever that plan changes."""

from collections import Counter

import pytest
from sqlmodel import Session

from app.auth.models import User
from app.core.db import engine, init_db
from app.core.nowplaying import NowPlaying
from app.feed import schedule
from app.feed.schemas import DeliveryResult, FeedPush, FeedSettingsUpdate
from app.feed.service import REFRESH_DEBOUNCE_MS, Stored, UserFeed
from app.feed.store import FeedStore

_next_user = iter(range(11_000, 12_000))


@pytest.fixture
def user_id():
    init_db()
    with Session(engine) as db:
        uid = next(_next_user)
        db.add(User(id=uid, email=f"nf-{uid}@example.com", created_at=0))
        db.commit()
        return uid


class Clock:
    def __init__(self, at=1_760_000_000_000.0):
        self.at = at

    def __call__(self):
        return self.at


class FakeSender:
    async def check(self, url):
        return None

    async def deliver(self, url, secret, body, event_type):
        return DeliveryResult(ok=True, detail="HTTP 200")


class Running:
    """Stands in for the scheduler task: the mapping only asks whether it runs."""

    def done(self):
        return False

    def cancelling(self):
        return 0


def running_feed(user_id, clock):
    feed = UserFeed(user_id, FeedStore(), FakeSender(), Counter(), Stored.load(FeedStore(), user_id), clock)
    feed.task = Running()  # type: ignore[assignment]
    feed._last_fetch_ms = clock.at - 60_000  # the opening fetch was a minute ago
    return feed


def latest(feed) -> NowPlaying:
    assert isinstance(feed.screens.latest, NowPlaying)
    return feed.screens.latest


def test_before_the_scheduler_starts_a_fetch_is_imminent(user_id):
    feed = UserFeed(user_id, FeedStore(), FakeSender(), Counter(), Stored.load(FeedStore(), user_id), Clock())
    assert feed.next_fetch(feed._clock()) == (0, "opened")


def test_track_ending(user_id):
    clock = Clock()
    feed = running_feed(user_id, clock)
    feed.on_push(FeedPush(playing=True, title="t", duration_ms=200_000, position_ms=50_000))
    clock.at += 10_000
    snap = feed.snapshot()
    assert snap.next_fetch_reason == "track_ending"
    assert snap.next_fetch_in_ms == 150_000 - 10_000 + schedule.TRACK_END_SLACK_MS


def test_paused_without_paused_check_has_no_fetch(user_id):
    clock = Clock()
    feed = running_feed(user_id, clock)
    feed.on_push(FeedPush(playing=False, title="t", duration_ms=200_000, position_ms=50_000))
    assert feed.next_fetch(clock.at) == (None, "paused")


def test_paused_with_paused_check_counts_down(user_id):
    FeedStore().update_settings(user_id, FeedSettingsUpdate(paused_check_s=60))
    clock = Clock()
    feed = running_feed(user_id, clock)
    feed._last_fetch_ms = clock.at
    feed.on_push(FeedPush(playing=False, title="t", duration_ms=200_000, position_ms=50_000))
    assert feed.next_fetch(clock.at) == (60_000, "paused_check")


def test_nothing_playing_and_nothing_planned(user_id):
    feed = running_feed(user_id, Clock())
    assert feed.next_fetch(feed._clock()) == (None, None)


def test_retry_after_an_unanswered_fetch(user_id):
    clock = Clock()
    feed = running_feed(user_id, clock)
    feed._last_fetch_ms = clock.at
    feed._missed = 1
    clock.at += 5_000
    assert feed.next_fetch(clock.at) == (schedule.FIRST_RETRY_MS - 5_000, "retry")


async def test_refresh_is_published_at_once(user_id):
    clock = Clock()
    feed = running_feed(user_id, clock)
    feed.on_push(FeedPush(playing=True, title="t", duration_ms=200_000, position_ms=0))
    await feed.request_refresh(False)
    snap = latest(feed)
    assert (snap.next_fetch_reason, snap.next_fetch_in_ms) == ("refresh", REFRESH_DEBOUNCE_MS)


async def test_hourly_limit_says_until_when_and_is_published(user_id):
    FeedStore().update_settings(user_id, FeedSettingsUpdate(hourly_cap=1))
    clock = Clock()
    feed = running_feed(user_id, clock)
    feed.attach_receiver(1)
    await feed._fetch("refresh", over_budget=False)
    clock.at += 6_000
    await feed._fetch("refresh", over_budget=False)  # bucket empty
    snap = latest(feed)
    assert snap.next_fetch_reason == "hourly" and snap.notice == "hourly"
    assert snap.next_fetch_in_ms == int(feed._blocked_until - clock.at) and snap.next_fetch_in_ms > 0


async def test_monthly_budget_has_no_time(user_id):
    FeedStore().update_settings(user_id, FeedSettingsUpdate(monthly_budget=0))
    feed = running_feed(user_id, Clock())
    feed.attach_receiver(1)
    await feed._fetch("track_ending", over_budget=False)
    snap = latest(feed)
    assert (snap.next_fetch_in_ms, snap.next_fetch_reason, snap.notice) == (None, "monthly", "monthly")


def test_a_settings_change_publishes_the_new_plan(user_id):
    clock = Clock()
    feed = running_feed(user_id, clock)
    feed.blocked, feed._blocked_until = "monthly", clock.at + 60_000
    feed.settings_changed()
    assert latest(feed).next_fetch_reason is None and latest(feed).notice is None


def test_spotify_snapshots_carry_none():
    snap = NowPlaying(True, "id", "n", "a", None, 1, 0, 0.0)
    assert (snap.next_fetch_in_ms, snap.next_fetch_reason) == (None, None)
