"""Room consumers share the normal per-owner registries."""

import asyncio
from collections.abc import Callable
from functools import partial

from starlette.concurrency import run_in_threadpool

from app.feed.routes import feeds, store as feed_store
from app.feed.service import Release as Stop
from app.spotify.routes import accounts, pollers

Release = Callable[[Stop], None]


async def _available(user_id: int, source: str) -> bool:
    if source == "feed":
        return await run_in_threadpool(feed_store.has_tokens, user_id)
    return source == "spotify" and (await run_in_threadpool(accounts.status, user_id)).connected


async def subscribe(user_id: int, source: str) -> tuple[asyncio.Queue, Release] | None:
    if not await _available(user_id, source):
        return None
    if source == "feed":
        feed, queue = await feeds.subscribe_screen(user_id, room=True)
        release = partial(feeds.unsubscribe_screen, feed, queue)
    else:
        poller, queue = pollers.subscribe(user_id)
        release = partial(pollers.unsubscribe, poller, queue)
    # Turned off between the look and the attaching? From here on RESUBSCRIBE says so.
    try:
        still = await _available(user_id, source)
    except BaseException:
        release(stop="now")
        raise
    if not still:
        release(stop="now")
        return None
    return queue, lambda stop: release(stop=stop)
