"""Look-ahead: the poller reads the user's Spotify queue once per track change and
warms the next track's lyrics. Fakes at the port boundary (Spotify client, lyrics
sources); the poller and LyricsService are the real ones."""

import asyncio

import pytest
from sqlmodel import Session, select

from app.auth.models import User
from app.core import db as core_db
from app.core.nowplaying import NowPlaying
from app.lyrics.models import LyricsText, TrackMatch
from app.lyrics.prefetch import warm
from app.lyrics.service import LyricsService, TrackInfo
from app.nowplaying.service import NowPlayingSources
from app.spotify import poller as poller_module
from app.spotify.poller import PollerRegistry
from app.spotify.ports import QueuedTrack, SpotifyRateLimited
from tests.test_lyrics_service import FakeSource, file_engine
from tests.test_poller import FakeAccounts


class QueueSpotify:
    """Plays `tracks[i]`; the test moves `i`. The queue is whatever follows it."""

    def __init__(self, tracks):
        self.tracks = tracks
        self.i = 0
        self.polls = 0
        self.queue_calls = 0
        self.queue_error: Exception | None = None

    async def refresh(self, creds, refresh_token):  # pragma: no cover - tokens never expire here
        raise AssertionError("no refresh expected")

    async def get_currently_playing(self, access_token):
        self.polls += 1
        tid = self.tracks[self.i]
        return NowPlaying(True, tid, f"Song {tid}", "Artist", None, 200_000, 1000, 0.0)

    async def get_queue(self, access_token):
        self.queue_calls += 1
        if self.queue_error is not None:
            raise self.queue_error
        return [QueuedTrack(t, f"Song {t}", "Artist", 200_000) for t in self.tracks[self.i + 1 :]]


@pytest.fixture(autouse=True)
def fast(monkeypatch):
    monkeypatch.setattr(poller_module.settings, "poll_interval_seconds", 0.005)
    monkeypatch.setattr(poller_module, "IDLE_POLL_SECONDS", 0.005)
    monkeypatch.setattr(poller_module, "POLLER_GRACE_SECONDS", 0.05)
    monkeypatch.setattr(poller_module, "ERROR_BACKOFF_SECONDS", 0.005)
    monkeypatch.setattr(poller_module, "QUEUE_MIN_GAP_SECONDS", 0.0)


class Recorder:
    def __init__(self):
        self.calls: list[tuple[int, list[str]]] = []
        self.event = asyncio.Event()

    async def __call__(self, user_id, upcoming):
        self.calls.append((user_id, [t.track_id for t in upcoming]))
        self.event.set()


async def _until(predicate, timeout=1.0):
    async def loop():
        while not predicate():
            await asyncio.sleep(0.002)

    await asyncio.wait_for(loop(), timeout)


async def test_queue_is_read_once_per_track_change_not_on_every_poll():
    spotify, prefetch = QueueSpotify(["a", "b", "c"]), Recorder()
    registry = PollerRegistry(spotify, FakeAccounts([1]), prefetch=prefetch)
    registry.subscribe(1)
    await _until(lambda: spotify.polls >= 20 and prefetch.calls)
    assert spotify.queue_calls == 1 and prefetch.calls == [(1, ["b"])]  # only the next track
    spotify.i = 1
    await _until(lambda: spotify.polls >= 40 and len(prefetch.calls) == 2)
    assert spotify.queue_calls == 2 and prefetch.calls[-1] == (1, ["c"])
    assert registry.counters["queue:requests"] == 2
    await registry.stop_all()


async def test_a_second_screen_or_a_room_shares_the_look_ahead():
    spotify = QueueSpotify(["a", "b"])
    registry = PollerRegistry(spotify, FakeAccounts([1]), prefetch=Recorder())
    registry.subscribe(1)
    registry.subscribe(1)  # e.g. rooms/upstream.py attaching a live consumer
    await _until(lambda: spotify.polls >= 20)
    assert spotify.queue_calls == 1
    await registry.stop_all()


async def test_rapid_changes_wait_for_the_gap_and_only_the_newest_is_read(monkeypatch):
    monkeypatch.setattr(poller_module, "QUEUE_MIN_GAP_SECONDS", 0.3)
    spotify, prefetch = QueueSpotify(["a", "b", "c", "d"]), Recorder()
    registry = PollerRegistry(spotify, FakeAccounts([1]), prefetch=prefetch)
    registry.subscribe(1)
    await _until(lambda: spotify.queue_calls == 1)
    for i in (1, 2):  # two skips inside the gap
        spotify.i = i
        await _until(lambda: spotify.polls >= 5 * (i + 1) + 10)
    assert spotify.queue_calls == 1
    await _until(lambda: spotify.queue_calls == 2)
    await asyncio.sleep(0.35)
    assert spotify.queue_calls == 2 and len(prefetch.calls) == 2 and prefetch.calls[-1] == (1, ["d"])
    await registry.stop_all()


async def test_rate_limit_backs_off_at_least_retry_after_and_polling_goes_on(monkeypatch):
    monkeypatch.setattr(poller_module, "QUEUE_BACKOFF_SECONDS", 0.01)
    spotify, prefetch = QueueSpotify(["a", "b", "c"]), Recorder()
    spotify.queue_error = SpotifyRateLimited(retry_after=0.4)
    registry = PollerRegistry(spotify, FakeAccounts([1]), prefetch=prefetch)
    _, screen = registry.subscribe(1)
    await _until(lambda: spotify.queue_calls == 1)
    spotify.queue_error = None
    spotify.i = 1  # a track change during the back-off waits for it
    polls = spotify.polls
    await asyncio.sleep(0.2)
    assert spotify.queue_calls == 1
    assert spotify.polls > polls + 10  # now-playing kept polling meanwhile
    assert (await asyncio.wait_for(screen.get(), 1)).track_id == "b"
    await _until(lambda: prefetch.calls)
    assert spotify.queue_calls == 2 and prefetch.calls == [(1, ["c"])]
    assert registry.counters["queue:rate_limited"] == 1
    await registry.stop_all()


async def test_back_off_doubles_and_survives_a_poller_restart(monkeypatch):
    monkeypatch.setattr(poller_module, "QUEUE_BACKOFF_SECONDS", 100.0)
    spotify = QueueSpotify(["a", "b"])
    spotify.queue_error = RuntimeError("500")
    registry = PollerRegistry(spotify, FakeAccounts([1]), prefetch=Recorder())
    registry.subscribe(1)
    await _until(lambda: spotify.queue_calls == 1)
    gate = registry._gates[1]
    assert gate.failures == 1 and gate.ready_in(0) > 0
    registry.restart(1)  # e.g. relinked: the new poller still waits
    registry.subscribe(1)
    await _until(lambda: spotify.polls >= 30)
    assert spotify.queue_calls == 1
    gate.failed(0.0)
    assert gate.blocked_until == pytest.approx(200.0)
    await registry.stop_all()


async def test_a_failing_queue_never_breaks_the_stream():
    spotify = QueueSpotify(["a", "b"])
    spotify.queue_error = RuntimeError("boom")
    registry = PollerRegistry(spotify, FakeAccounts([1]), prefetch=Recorder())
    poller, screen = registry.subscribe(1)
    await _until(lambda: spotify.queue_calls == 1 and spotify.polls >= 10)
    assert isinstance(await asyncio.wait_for(screen.get(), 1), NowPlaying) and not poller.task.done()
    await registry.stop_all()


async def test_a_failing_prefetch_never_breaks_the_stream():
    async def broken(user_id, upcoming):
        raise RuntimeError("lyrics provider down")

    spotify = QueueSpotify(["a", "b"])
    registry = PollerRegistry(spotify, FakeAccounts([1]), prefetch=broken)
    poller, _ = registry.subscribe(1)
    await _until(lambda: spotify.queue_calls == 1 and spotify.polls >= 10)
    assert not poller.task.done()
    await registry.stop_all()


async def test_stopping_the_poller_cancels_its_prefetch():
    started, cancelled = asyncio.Event(), asyncio.Event()

    async def slow(user_id, upcoming):
        started.set()
        try:
            await asyncio.sleep(10)
        except asyncio.CancelledError:
            cancelled.set()
            raise

    registry = PollerRegistry(QueueSpotify(["a", "b"]), FakeAccounts([1]), prefetch=slow)
    registry.subscribe(1)
    await asyncio.wait_for(started.wait(), 1)
    registry.restart(1)
    await asyncio.wait_for(cancelled.wait(), 1)


async def test_no_queue_without_a_prefetcher():
    spotify = QueueSpotify(["a", "b"])
    registry = PollerRegistry(spotify, FakeAccounts([1]))
    registry.subscribe(1)
    await _until(lambda: spotify.polls >= 10)
    assert spotify.queue_calls == 0
    await registry.stop_all()


async def test_feed_mode_starts_no_poller_and_reads_no_queue(tmp_path, monkeypatch):
    engine = file_engine(tmp_path / "feed.db")
    monkeypatch.setattr(core_db, "engine", engine)
    spotify = QueueSpotify(["a", "b"])
    registry = PollerRegistry(spotify, FakeAccounts([1]), prefetch=Recorder())

    class Accounts:
        def status(self, user_id):
            return type("S", (), {"connected": True})()

    class Feeds:
        async def subscribe_screen(self, user_id):
            return object(), asyncio.Queue()

        def resubscribe(self, user_id):
            pass

    class FeedStore:
        def has_tokens(self, user_id):
            return True

    with Session(engine) as db:
        db.add(User(id=1, email="u@example.com", created_at=0))
        db.commit()
    sources = NowPlayingSources(Accounts(), registry, FeedStore(), Feeds())
    await sources.select(1, "feed")
    source, _, _ = await sources.subscribe(1)
    await asyncio.sleep(0.05)
    assert source == "feed" and registry.snapshot() == [] and spotify.queue_calls == 0 and spotify.polls == 0


async def test_warm_resolves_the_next_track_with_the_readers_order_and_caches_it(tmp_path, monkeypatch):
    engine = file_engine(tmp_path / "warm.db")
    with Session(engine) as db:
        db.add(User(id=7, email="u@example.com", created_at=0))
        db.commit()
    monkeypatch.setattr(core_db, "engine", engine)
    netease, lrclib = FakeSource("netease"), FakeSource("lrclib")
    service = LyricsService([netease, lrclib])
    track = TrackInfo("next-1", "Song", "Artist", 200_000)

    await warm(service, 7, [track])
    # Latin title, default preferences: LRCLIB first, NetEase never reached.
    assert len(lrclib.search_calls) == 1 and lrclib.fetch_calls == ["s1"] and netease.search_calls == []
    with Session(engine) as db:
        assert [r.source for r in db.exec(select(TrackMatch))] == ["lrclib"]
        assert db.get(LyricsText, ("lrclib", "s1")) is not None
    # The screen's own request for it, when the track starts: no provider call.
    result = await service.get_lyrics(track, ["lrclib", "netease"], 7)
    assert result.source == "lrclib" and len(lrclib.search_calls) == 1 and len(lrclib.fetch_calls) == 1
    assert service.counters["prefetch:searched"] == 1 and service.counters["cached"] == 1
    assert service.counters["searched"] == 0  # prefetches don't skew the readers' hit rate

    await warm(service, 7, [track])  # already cached: no provider request
    assert len(lrclib.search_calls) == 1 and service.counters["prefetch:cached"] == 1


async def test_screen_asking_during_a_prefetch_waits_for_it_instead_of_searching_again(tmp_path, monkeypatch):
    engine = file_engine(tmp_path / "lock.db")
    with Session(engine) as db:
        db.add(User(id=7, email="u@example.com", created_at=0))
        db.commit()
    monkeypatch.setattr(core_db, "engine", engine)

    class SlowSource(FakeSource):
        async def search(self, keywords):
            await asyncio.sleep(0.1)
            return await super().search(keywords)

    lrclib = SlowSource("lrclib")
    service = LyricsService([lrclib])
    track = TrackInfo("next-2", "Song", "Artist", 200_000)
    warming = asyncio.create_task(warm(service, 7, [track]))
    await asyncio.sleep(0.02)
    result = await service.get_lyrics(track, ["lrclib"], 7)
    await warming
    assert result.source == "lrclib" and len(lrclib.search_calls) == 1


async def test_lookups_side_by_side_on_the_real_engine_setup_both_write(tmp_path, monkeypatch):
    """Two tracks looked up at once (a screen's first song and the next one's prefetch)
    on separate connections, with core/db.py's WAL + explicit BEGIN: the slower one must
    not fail its write because the other committed while it waited on the provider."""
    monkeypatch.setattr(core_db, "engine", file_engine(tmp_path / "wal.db"))

    class Slow(FakeSource):
        def __init__(self, name, delay):
            super().__init__(name)
            self.delay = delay

        async def search(self, keywords):
            await asyncio.sleep(self.delay)
            return await super().search(keywords)

    service = LyricsService([Slow("lrclib", 0.05)])
    slower = LyricsService([Slow("lrclib", 0.2)])

    async def look(svc, track_id):
        return await svc.get_lyrics(TrackInfo(track_id, "Song", "Artist", 200_000), ["lrclib"])

    a, b = await asyncio.gather(look(slower, "t-slow"), look(service, "t-fast"))
    assert a.source == b.source == "lrclib"
    assert slower.counters["error:lrclib"] == 0
