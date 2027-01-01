"""Revoking a feed token ends that token's open event streams, whichever way it is
revoked. The route handlers are called directly: the test client only returns a
response once its body has ended, which is the very thing being tested."""

import asyncio
import time

import pytest
from fastapi import HTTPException
from sqlmodel import Session

from app.account.service import delete_account
from app.auth.models import User
from app.core.db import engine, init_db
from app.feed.deps import feed_user
from app.feed.routes import events, feeds, revoke_token, store
from app.nowplaying.routes import feed_forget_me
from app.spotify.routes import pollers


@pytest.fixture
def user():
    init_db()
    with Session(engine, expire_on_commit=False) as db:
        row = User(email=f"revoke-{time.time_ns()}@example.com", created_at=0)
        db.add(row)
        db.commit()
    yield row
    feeds.forget(row.id)


def bearer(token):
    return f"Bearer {token}"


async def connect(user, token):
    response = await events(user_id=feed_user(bearer(token)), authorization=bearer(token))
    return response.body_iterator


async def rest(stream) -> list:
    """What the stream still sends before it ends; fails if it stays open."""

    async def drain():
        return [item async for item in stream]

    return await asyncio.wait_for(drain(), 2)


async def by_the_receiver(user, token, row):
    await feed_forget_me(user_id=user.id, authorization=bearer(token))


async def by_the_user(user, token, row):
    await revoke_token(row.id, user=user)


async def by_deleting_the_account(user, token, row):
    await delete_account(user.id, pollers, feeds)


REVOKE = [by_the_receiver, by_the_user, by_deleting_the_account]


async def refused(token):
    with pytest.raises(HTTPException) as error:
        feed_user(bearer(token))
    assert error.value.status_code == 401


@pytest.mark.parametrize("revoke", REVOKE)
async def test_revoking_the_last_token_ends_its_streams_with_nothing_more_sent(user, revoke):
    token, row = store.create_token(user.id, "KTV")
    waiting, unread = await connect(user, token), await connect(user, token)
    feed, screen = await feeds.subscribe_screen(user.id)  # a scheduler runs: it sends "fetch" …
    first = await asyncio.wait_for(anext(waiting), 2)
    assert first["event"] == "fetch"
    pending = asyncio.create_task(rest(waiting))  # connected and waiting for the next event
    await asyncio.sleep(0.01)

    await revoke(user, token, row)  # … and would say "stop" when the feed is turned off
    assert await pending == []
    assert await rest(unread) == []  # not even the fetch it hadn't read yet
    assert not feed.receivers
    with pytest.raises(asyncio.CancelledError):
        await feed.task
    await refused(token)
    feeds.unsubscribe_screen(feed, screen)


@pytest.mark.parametrize("revoke", REVOKE[:2])
async def test_another_tokens_stream_stays_open(user, revoke):
    token, row = store.create_token(user.id, "KTV")
    other, _ = store.create_token(user.id, "Home Assistant")
    gone, kept = await connect(user, token), await connect(user, other)
    feed, screen = await feeds.subscribe_screen(user.id)
    assert (await asyncio.wait_for(anext(kept), 2))["event"] == "fetch"

    await revoke(user, token, row)
    assert await rest(gone) == []
    assert len(feed.receivers) == 1 and feed.running  # the feed itself carries on
    assert await feed.ping()
    assert (await asyncio.wait_for(anext(kept), 2))["event"] == "ping"
    await refused(token)
    assert feed_user(bearer(other)) == user.id
    feeds.unsubscribe_screen(feed, screen, stop="now")
    await kept.aclose()


async def test_a_token_revoked_while_its_stream_was_being_opened_gets_401(user):
    """The token is checked in a worker thread; it can be revoked before the stream is
    attached, and a stream attached after that would never be closed."""
    token, row = store.create_token(user.id, "KTV")
    user_id = feed_user(bearer(token))  # accepted …
    await by_the_user(user, token, row)  # … then revoked
    with pytest.raises(HTTPException) as error:
        await events(user_id=user_id, authorization=bearer(token))
    assert error.value.status_code == 401 and not (await feeds.feed(user.id)).receivers


async def test_a_token_revoked_between_the_check_and_the_attaching_gets_no_stream(user, monkeypatch):
    token, row = store.create_token(user.id, "KTV")
    authorization, user_id = bearer(token), feed_user(bearer(token))
    find_feed = feeds.feed

    async def revoked_meanwhile(wanted):
        feed = await find_feed(wanted)
        if store.token_id(token) is not None:
            await revoke_token(row.id, user=user)  # finds no stream of this token to close yet
        return feed

    monkeypatch.setattr(feeds, "feed", revoked_meanwhile)
    with pytest.raises(HTTPException) as caught:
        await events(user_id=user_id, authorization=authorization)
    monkeypatch.undo()
    assert caught.value.status_code == 401
    assert not (await feeds.feed(user.id)).receivers
