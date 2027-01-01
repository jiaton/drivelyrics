"""The stall of 2026-12-31: 21 signed-in requests at once each held a pooled connection
for their session lookup; the async routes then asked for a second one on the event
loop, which waited for the pool, so no request could finish and give one back.
tests/conftest.py also fails any test in which the app uses the database on the loop."""

import asyncio
import threading

import httpx
import pytest
from sqlalchemy.pool import NullPool

from app.core.db import begin_write, engine, new_session, run_db
from app.feed.store import FeedStore
from app.main import app
from app.rooms.admission import Throttled, UnknownCode
from app.rooms.service import RoomService
from tests.test_db_locked import new_user

ORIGIN = {"Origin": "http://testserver"}


def browser():
    return httpx.AsyncClient(transport=httpx.ASGITransport(app), base_url="http://testserver", timeout=60)


async def test_many_signed_in_requests_at_once_all_finish():
    new_user("pool-tables@example.com")
    async with browser() as client:
        await client.post("/api/auth/dev-login", json={"email": "pool-many@example.com"})
        token = (await client.post("/api/feed/tokens", json={"name": "KTV"})).json()["token"]
        auth = {"Authorization": f"Bearer {token}"}
        calls = [
            lambda: client.get("/api/feed/tokens"),
            lambda: client.get("/api/now-playing/sources"),
            lambda: client.get("/api/feed/settings"),
            lambda: client.get("/api/feed/status"),
            lambda: client.get("/api/feed/v1/me", headers=auth),
            lambda: client.put("/api/feed/settings", json={"monthly_budget": 500}),
            lambda: client.get("/api/rooms/current", params={"tab_id": "pool-test-tab-0001"}),
        ]
        async with asyncio.timeout(20):
            answers = await asyncio.gather(*(calls[i % len(calls)]() for i in range(20 * len(calls))))
    assert {a.status_code for a in answers} == {200}


def test_every_worker_thread_can_hold_two_connections():
    import anyio

    async def threads():
        return anyio.to_thread.current_default_thread_limiter().total_tokens

    assert engine.pool.size() + engine.pool._max_overflow >= 2 * anyio.run(threads)
    assert not isinstance(engine.pool, NullPool)


async def test_the_loop_runs_on_while_a_write_waits_for_the_lock():
    user_id = new_user("pool-lock@example.com")
    with new_session() as holder:
        begin_write(holder)
        waiting = asyncio.create_task(run_db(begin_write))
        for _ in range(20):
            await asyncio.sleep(0.005)
        assert not waiting.done()
        holder.commit()
    await asyncio.wait_for(waiting, 5)
    assert FeedStore().settings(user_id).monthly_budget


async def test_a_cancelled_caller_leaves_a_whole_transaction_behind():
    user_id = new_user("pool-cancel@example.com")
    started, go = threading.Event(), threading.Event()

    def work(db):
        from app.preferences.service import set_track_offset

        started.set()
        go.wait(5)
        set_track_offset(db, user_id, "t", 250)

    task = asyncio.create_task(run_db(work))
    while not started.is_set():
        await asyncio.sleep(0.002)
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    go.set()

    def saved(db):
        from app.preferences.service import track_offset

        return track_offset(db, user_id, "t")

    async with asyncio.timeout(5):
        while await run_db(saved) != 250:
            await asyncio.sleep(0.005)
    assert engine.pool.checkedout() == 0


async def test_guesses_sent_side_by_side_share_one_miss_budget():
    new_user("pool-guesses@example.com")
    gate = RoomService().admission
    answers = await asyncio.gather(*(gate.join("198.51.100.77", "ZZZZZZ") for _ in range(25)), return_exceptions=True)
    assert sum(isinstance(a, UnknownCode) for a in answers) == 10
    assert sum(isinstance(a, Throttled) for a in answers) == 15
