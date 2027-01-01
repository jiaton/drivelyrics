"""Test settings, set before anything imports app.core.config (which reads them once).
Environment variables win over backend/.env, which in a dev checkout is a symlink to
the production values — tests must never touch those."""

import asyncio
import atexit
import inspect
import os
import shutil
import sys
import tempfile
from pathlib import Path

import pytest
from cryptography.fernet import Fernet

# RAM-backed when available: on the NAS every fsync to disk costs ~0.7s.
_TMP = tempfile.mkdtemp(prefix="lyric-test-", dir="/dev/shm" if os.path.isdir("/dev/shm") else None)
atexit.register(shutil.rmtree, _TMP, ignore_errors=True)  # RAM: don't leave one per run

os.environ.update(
    {
        "ENCRYPTION_KEY": Fernet.generate_key().decode(),
        "DATABASE_PATH": os.path.join(_TMP, "app.db"),
        "PUBLIC_BASE_URL": "http://testserver",
        "DEV_LOGIN": "true",
        "OWNER_EMAIL": "owner@example.com",
        "GOOGLE_CLIENT_ID": "",
        "GOOGLE_CLIENT_SECRET": "",
        "GITHUB_CLIENT_ID": "",
        "GITHUB_CLIENT_SECRET": "",
        "RESEND_API_KEY": "",
        "SPOTIFY_CLIENT_ID": "legacy-client-id",
        "SPOTIFY_CLIENT_SECRET": "legacy-client-secret",
    }
)


_APP = str(Path(__file__).parents[1] / "app") + os.sep


def _app_code_on_the_event_loop() -> str | None:
    """The app's coroutine (or event-loop callback) this is running in, if any. A test that
    calls sync code itself, on its own loop, is not what this looks for."""
    if asyncio._get_running_loop() is None:
        return None
    innermost_app = None
    frame = sys._getframe(1)
    while frame is not None:
        name = frame.f_code.co_filename
        if name.startswith(_APP):
            innermost_app = innermost_app or f"{name.removeprefix(_APP)}:{frame.f_lineno} {frame.f_code.co_name}"
        if frame.f_code.co_flags & (inspect.CO_COROUTINE | inspect.CO_ASYNC_GENERATOR):
            return innermost_app if name.startswith(_APP) else None
        frame = frame.f_back
    return innermost_app


@pytest.fixture(autouse=True)
def no_database_on_the_event_loop():
    """Fails a test in which the app took a database connection on the event loop: waiting
    for one there stops everything, whoever holds them included (the stall of 2026-12-31:
    21 signed-in requests at once). Use core/db.run_db or run_in_threadpool."""
    from sqlalchemy import event
    from sqlalchemy.pool import Pool

    found = set()

    def checkout(*_):
        if where := _app_code_on_the_event_loop():
            found.add(where)

    event.listen(Pool, "checkout", checkout)
    yield
    event.remove(Pool, "checkout", checkout)
    assert not found, f"database used on the event loop: {sorted(found)}"


@pytest.fixture
def tmp_path():
    return Path(tempfile.mkdtemp(dir=_TMP))


@pytest.fixture
def app_client():
    """A fresh browser (own cookie jar) against the app, lifespan included."""
    from fastapi.testclient import TestClient

    from app.main import app

    clients = []

    def make():
        client = TestClient(app)
        client.__enter__()
        clients.append(client)
        return client

    yield make
    for client in clients:
        client.__exit__(None, None, None)


def sign_in(client, email: str) -> dict:
    resp = client.post("/api/auth/dev-login", json={"email": email})
    assert resp.status_code == 200, resp.text
    return resp.json()
