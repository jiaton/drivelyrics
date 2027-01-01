"""Which source a user's screens show — their Spotify app or the now-playing feed they
push — and handing each screen's stream to it. The user picks; there's no automatic
switching (owner's decision, 2026-10-15). Reads across spotify/, feed/ and preferences/
on purpose: like account/, it's only the wiring between them."""

import asyncio
from collections.abc import Callable
from functools import partial

from starlette.concurrency import run_in_threadpool

from app.core.db import new_session, run_db
from app.feed.service import FeedRegistry, Release
from app.feed.store import FeedStore
from app.nowplaying.schemas import Source, SourcesResponse
from app.preferences.service import get_preferences, set_now_playing_source
from app.spotify.poller import PollerRegistry
from app.spotify.service import SpotifyAccounts


def effective_source(selected: str, spotify_connected: bool, feed_enabled: bool) -> Source | None:
    available: list[Source] = [s for s, ok in (("spotify", spotify_connected), ("feed", feed_enabled)) if ok]
    if not available:
        return None
    return selected if selected in available else available[0]  # type: ignore[return-value]


class NowPlayingSources:
    def __init__(self, accounts: SpotifyAccounts, pollers: PollerRegistry, feed_store: FeedStore, feeds: FeedRegistry) -> None:
        self._accounts = accounts
        self._pollers = pollers
        self._feed_store = feed_store
        self._feeds = feeds

    def info(self, user_id: int) -> SourcesResponse:
        """Sync, for worker threads. One connection at a time: a thread holding one while
        it waits for the next is how the pool used to run dry."""
        with new_session() as db:
            selected = get_preferences(db, user_id).now_playing_source
        spotify = self._accounts.status(user_id).connected
        feed = self._feed_store.has_tokens(user_id)
        return SourcesResponse(selected=selected, effective=effective_source(selected, spotify, feed), spotify_connected=spotify, feed_enabled=feed)

    async def select(self, user_id: int, source: Source) -> SourcesResponse:
        if await run_db(lambda db: set_now_playing_source(db, user_id, source)):
            # Open screens end their stream and reconnect to the newly chosen source.
            self._pollers.restart(user_id)
            self._feeds.resubscribe(user_id)
        return await run_in_threadpool(self.info, user_id)

    async def subscribe(self, user_id: int) -> tuple[Source, asyncio.Queue, Callable[[], None]] | None:
        """(source, queue of snapshots/sentinels, unsubscribe) for one screen, or None
        when the user has no source set up."""
        source = (await run_in_threadpool(self.info, user_id)).effective
        while source is not None:
            queue, release = await self._attach(user_id, source)
            # It may have changed between the look and the attaching, when this screen
            # couldn't be told yet (RESUBSCRIBE). From here on it will be.
            try:
                now = (await run_in_threadpool(self.info, user_id)).effective
            except BaseException:
                release("now")
                raise
            if now == source:
                return source, queue, partial(release, "grace")
            release("now")
            source = now
        return None

    async def _attach(self, user_id: int, source: Source) -> tuple[asyncio.Queue, Callable[[Release], None]]:
        if source == "feed":
            feed, queue = await self._feeds.subscribe_screen(user_id)
            return queue, lambda stop: self._feeds.unsubscribe_screen(feed, queue, stop=stop)
        poller, queue = self._pollers.subscribe(user_id)
        return queue, lambda stop: self._pollers.unsubscribe(poller, queue, stop=stop)
