"""SQLite (WAL) refuses a write from a transaction whose read snapshot another
connection has committed past: "database is locked", at once, whatever the busy timeout.
Two real connections on the test database, like two requests at the same moment."""

import threading

from sqlmodel import Session

from app.auth.models import User
from app.core.db import begin_write, engine, init_db
from app.feed import store as feed_store_module
from app.feed.store import FeedStore
from app.nowplaying import routes as nowplaying_routes
from app.preferences.service import set_track_offset, track_offset
from tests.conftest import sign_in


def other_connection_writes(user_id):
    with Session(engine) as db:
        begin_write(db)  # so that this one can wait its turn, too
        set_track_offset(db, user_id, "elsewhere", 100)


def test_choosing_the_source_survives_another_connections_commit(app_client, monkeypatch):
    """What /link does right after approving, while the new receiver's first request
    stamps its token's last use on a connection of its own."""
    client = app_client()
    sign_in(client, "locked-source@example.com")
    client.get("/api/preferences")  # the row exists
    client.post("/api/feed/tokens", json={"name": "KTV"})
    select = nowplaying_routes.sources.select

    def after_another_commit(db, uid, source):
        assert db.in_transaction()  # the request already read (its session and user)
        other_connection_writes(uid)
        return select(db, uid, source)

    monkeypatch.setattr(nowplaying_routes.sources, "select", after_another_commit)
    response = client.put("/api/now-playing/source", json={"source": "feed"})
    assert response.status_code == 200 and response.json()["selected"] == "feed"
    assert client.get("/api/now-playing/sources").json()["selected"] == "feed"


def test_creating_a_token_survives_a_write_between_its_read_and_its_insert(monkeypatch):
    init_db()
    with Session(engine) as db:
        user = User(email="locked-token@example.com", created_at=0)
        db.add(user)
        db.commit()
        user_id = user.id
    writer = threading.Thread(target=other_connection_writes, args=(user_id,))
    real_hash = feed_store_module._hash

    def write_meanwhile(token):  # called after the tokens were counted
        writer.start()
        writer.join(0.5)  # it either commits now, or waits for create_token's commit
        return real_hash(token)

    monkeypatch.setattr(feed_store_module, "_hash", write_meanwhile)
    token, _ = FeedStore().create_token(user_id, "KTV")
    writer.join(10)
    assert not writer.is_alive()
    monkeypatch.undo()
    assert FeedStore().user_for_token(token) == user_id
    with Session(engine) as db:
        assert track_offset(db, user_id, "elsewhere") == 100
