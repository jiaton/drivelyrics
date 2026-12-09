"""Room consumers share the normal per-owner registries."""

import asyncio
from collections.abc import Callable

from app.feed.routes import feeds, store as feed_store
from app.feed.service import Release as Stop
from app.spotify.routes import accounts, pollers

Release = Callable[[Stop], None]


def subscribe(user_id: int, source: str) -> tuple[asyncio.Queue, Release] | None:
    if source == "feed" and feed_store.has_tokens(user_id):
        feed, queue = feeds.subscribe_screen(user_id, room=True)
        return queue, lambda stop: feeds.unsubscribe_screen(feed, queue, stop=stop)
    if source == "spotify" and accounts.status(user_id).connected:
        poller, queue = pollers.subscribe(user_id)
        return queue, lambda stop: pollers.unsubscribe(poller, queue, stop=stop)
    return None
