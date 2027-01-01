"""What changes while a coroutine waits for its DB step in a worker thread: it must act on
how things are once it's back on the loop, not on what the thread read before."""

import asyncio

import pytest
from fastapi import HTTPException
from sqlmodel import Session

from app.account.service import delete_account
from app.auth.models import User
from app.auth.service import create_session
from app.core.db import engine, new_session
from app.feed import routes as feed_routes
from app.feed.routes import feeds, store
from app.nowplaying.routes import sources
from app.rooms import upstream
from app.rooms.schemas import RoomFence, RoomStart
from app.rooms.service import RoomService
from app.rooms.store import Owner
from app.spotify.ports import TokenBundle
from app.spotify.routes import accounts, pollers
from tests.test_db_locked import new_user

TAB = "after-db-step-tab-01"


@pytest.fixture
async def user_id(request):
    uid = new_user(f"after-{request.node.name}@example.com")
    yield uid
    feeds.forget(uid)
    pollers.restart(uid)


def once_after(target, name, monkeypatch, happens):
    """`target.name(…)` as before, but `happens()` runs on the loop right after its first
    call, before the caller goes on: as if its thread had been slow to report back."""
    real, done = getattr(target, name), []

    async def call(*args, **kwargs):
        result = await real(*args, **kwargs)
        if not done:
            done.append(1)
            await happens()
        return result

    monkeypatch.setattr(target, name, call)


@pytest.fixture
def both_sources(user_id, monkeypatch):
    accounts.save_app(user_id, "0" * 32, "1" * 32)
    accounts.save_token(user_id, TokenBundle("access", "refresh", 3600))
    _, row = store.create_token(user_id, "KTV")

    async def idle(self):
        await asyncio.Event().wait()

    monkeypatch.setattr("app.spotify.poller.UserPoller.run", idle)
    return row


def slow_first_call(target, name, monkeypatch, happens):
    """The sync `target.name(…)`, called in a worker thread: once it has read, `happens()`
    runs on the event loop before the result gets there."""
    real, loop, done = getattr(target, name), asyncio.get_running_loop(), []

    def call(*args, **kwargs):
        result = real(*args, **kwargs)
        if not done:
            done.append(1)
            asyncio.run_coroutine_threadsafe(happens(), loop).result(10)
        return result

    monkeypatch.setattr(target, name, call)


async def test_a_source_chosen_while_a_stream_opens_is_the_one_it_shows(user_id, both_sources, monkeypatch):
    await sources.select(user_id, "feed")
    slow_first_call(sources, "info", monkeypatch, lambda: sources.select(user_id, "spotify"))
    source, queue, unsubscribe = await sources.subscribe(user_id)
    assert source == "spotify"
    assert pollers._pollers[user_id].broadcaster.subscriber_count == 1
    assert not (await feeds.feed(user_id)).running  # nothing of the wrong one left behind
    unsubscribe()


async def test_the_feed_turned_off_while_its_stream_opens_falls_back(user_id, both_sources, monkeypatch):
    await sources.select(user_id, "feed")
    slow_first_call(sources, "info", monkeypatch, lambda: feeds.revoke_token(user_id, both_sources.id))
    source, _, unsubscribe = await sources.subscribe(user_id)
    assert source == "spotify" and not (await feeds.feed(user_id)).running
    unsubscribe()


async def test_a_room_does_not_follow_a_source_turned_off_while_it_attached(user_id, both_sources, monkeypatch):
    slow_first_call(store, "has_tokens", monkeypatch, lambda: feeds.revoke_token(user_id, both_sources.id))
    assert await upstream.subscribe(user_id, "feed") is None
    assert not (await feeds.feed(user_id)).running

    async def unlink():
        accounts.remove_app(user_id)
        pollers.restart(user_id)

    slow_first_call(accounts, "status", monkeypatch, unlink)
    assert await upstream.subscribe(user_id, "spotify") is None
    assert user_id not in pollers._pollers


@pytest.mark.parametrize("source", ["feed", "spotify"])
async def test_giving_up_while_attaching_leaves_nothing_attached(user_id, both_sources, monkeypatch, source):
    """The last guest leaves, or the browser closes, during the second look."""
    await sources.select(user_id, source)
    for subscribe, target, name in (
        (lambda: sources.subscribe(user_id), sources, "info"),
        (lambda: upstream.subscribe(user_id, source), *((store, "has_tokens") if source == "feed" else (accounts, "status"))),
    ):
        real, calls, task = getattr(target, name), [], None
        loop = asyncio.get_running_loop()

        def call(*args):
            calls.append(1)
            if len(calls) == 2:
                loop.call_soon_threadsafe(task.cancel)
            return real(*args)

        with monkeypatch.context() as patch:
            patch.setattr(target, name, call)
            task = asyncio.create_task(subscribe())
            with pytest.raises(asyncio.CancelledError):
                await task
        assert len(calls) == 2
        assert not (await feeds.feed(user_id)).watching and user_id not in pollers._pollers


async def test_a_revoked_token_opening_its_stream_causes_no_fetch(user_id, monkeypatch):
    token, row = store.create_token(user_id, "KTV")
    store.create_token(user_id, "another one")  # so that the feed stays on
    feed, _ = await feeds.subscribe_screen(user_id)
    feed._soon = None
    once_after(feeds, "feed", monkeypatch, lambda: feed_routes.revoke_token(row.id, user=User(id=user_id, email="x", created_at=0)))
    with pytest.raises(HTTPException) as refused:
        await feed_routes.events(user_id=user_id, authorization=f"Bearer {token}")
    assert refused.value.status_code == 401
    assert feed._soon is None and not feed.receivers


async def test_a_receiver_that_connects_while_someone_watches_is_asked(user_id):
    token, _ = store.create_token(user_id, "KTV")
    feed, _ = await feeds.subscribe_screen(user_id)
    feed._soon = None
    await feed_routes.events(user_id=user_id, authorization=f"Bearer {token}")
    assert feed._soon.reason == "opened"


async def hosted_room(user_id):
    service = RoomService()
    with new_session() as db:
        token = create_session(db, user_id, "dev")
    from app.auth.service import _hash

    owner = Owner(user_id, _hash(token))
    invite = await service.create(owner, RoomStart(tab_id=TAB, presentation={"mode": "waiting"}))
    grant = (await service.admission.join("192.0.2.9", invite.code)).grant
    return service, owner, invite, grant


@pytest.mark.parametrize("how", ["ended", "account deleted"])
@pytest.mark.parametrize("idle", [False, True])
async def test_a_guest_whose_room_ended_meanwhile_is_told_so(user_id, monkeypatch, how, idle):
    service, owner, invite, grant = await hosted_room(user_id)
    if idle:  # no guest for a while: the runtime was dropped
        service.runtime.rooms.clear()

    async def end():
        if how == "ended":
            lease = invite.room.lease
            await service.end(owner, RoomFence(tab_id=TAB, generation=lease.generation, sequence=lease.sequence + 1))
        else:
            await delete_account(user_id, pollers, feeds)
            service.runtime.end_owner(user_id)

    once_after(service.admission, "read", monkeypatch, end)
    stream = await service.guest_stream("192.0.2.9", grant)
    first = await asyncio.wait_for(anext(stream), 2)
    assert '"availability":"ended"' in first["data"]
    assert not service.runtime.rooms


async def test_a_room_ended_while_its_offset_was_read_is_not_revived(user_id, monkeypatch):
    service, owner, invite, grant = await hosted_room(user_id)
    service.runtime.rooms.clear()
    lease = invite.room.lease

    async def end():
        await service.end(owner, RoomFence(tab_id=TAB, generation=lease.generation, sequence=lease.sequence + 1))

    slow_first_call(service.store, "offset", monkeypatch, end)
    first = await asyncio.wait_for(anext(await service.guest_stream("192.0.2.9", grant)), 2)
    assert '"availability":"ended"' in first["data"] and not service.runtime.rooms


async def test_a_request_outlasting_its_accounts_deletion_leaves_no_feed_behind(user_id, monkeypatch):
    slow_first_call(store, "settings", monkeypatch, lambda: delete_account(user_id, pollers, feeds))
    with pytest.raises(Exception) as gone:
        await feeds.subscribe_screen(user_id)
    assert type(gone.value).__name__ == "AccountGone"
    assert user_id not in feeds._feeds
    with Session(engine) as db:
        assert db.get(User, user_id) is None
