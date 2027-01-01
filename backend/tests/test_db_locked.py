"""SQLite (WAL) refuses a write from a transaction whose read snapshot another
connection has committed past: "database is locked", at once, whatever the busy timeout.
Two real connections on the test database, like two requests at the same moment."""

import logging
import threading
import time
from contextlib import contextmanager
from types import SimpleNamespace

import pytest
from sqlalchemy import event
from sqlmodel import Session, create_engine

from app.auth import service as auth_service
from app.auth.models import User
from app.core import db as core_db
from app.core.config import settings
from app.core.db import begin_write, engine, init_db
from app.feed import store as feed_store_module
from app.feed.schemas import FeedSettingsUpdate
from app.feed.store import FeedStore
from app.lyrics import routes as lyrics_routes
from app.lyrics.cantonese import is_cantonese
from app.lyrics.models import LyricsText, TrackMatch
from app.lyrics.service import LyricsService
from app.nowplaying import routes as nowplaying_routes
from app.preferences import routes as preferences_routes
from app.preferences.models import UserPreferences
from app.preferences.schemas import PreferencesUpdate
from app.preferences.service import get_preferences, set_track_offset, track_offset, update_preferences
from tests.conftest import sign_in
from tests.test_lyrics_service import CANTO_LRC, RomanizingSource


def other_connection_writes(user_id):
    with Session(engine) as db:
        begin_write(db)  # so that this one can wait its turn, too
        set_track_offset(db, user_id, "elsewhere", 100)


def new_user(email):
    init_db()
    with Session(engine) as db:
        user = User(email=email, created_at=0)
        db.add(user)
        db.commit()
        return user.id


def after_another_commit(service_function):
    """`service_function(db, user_id, …)`, called once another connection has committed
    past what the request (its session and user lookup) already read."""

    def call(db, user_id, *args):
        assert db.in_transaction()
        other_connection_writes(user_id)
        return service_function(db, user_id, *args)

    return call


@contextmanager
def a_write_just_before(statement, user_id):
    """Another connection tries to write right before `statement` (a prefix) is executed:
    it either commits now, past what the session has read, or waits for its commit."""
    writer = threading.Thread(target=other_connection_writes, args=(user_id,))

    def meanwhile(_conn, _cursor, sql, *_):
        if sql.startswith(statement) and writer.ident is None:
            writer.start()
            writer.join(0.5)

    event.listen(engine, "before_cursor_execute", meanwhile)
    try:
        yield
    finally:
        event.remove(engine, "before_cursor_execute", meanwhile)
    assert writer.ident is not None, f"never ran: {statement}"
    writer.join(10)
    assert not writer.is_alive()


def impatient_engine():
    """Gives up on a held write lock at once instead of after SQLite's 5 s."""
    impatient = create_engine(f"sqlite:///{settings.database_path}", connect_args={"timeout": 0.05})
    event.listen(impatient, "connect", core_db._sqlite_pragmas)
    event.listen(impatient, "begin", core_db._sqlite_begin)
    return impatient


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


def test_saving_a_track_offset_survives_another_connections_commit(app_client, monkeypatch):
    client = app_client()
    sign_in(client, "locked-offset@example.com")
    monkeypatch.setattr(preferences_routes, "set_track_offset", after_another_commit(set_track_offset))
    for offset in (250, 500, 0):  # insert, update, delete
        response = client.put("/api/preferences/track-offset", json={"track_id": "t", "offset_ms": offset})
        assert response.status_code == 200 and response.json()["offset_ms"] == offset


def test_a_pick_clears_the_offset_after_another_connections_commit(app_client, monkeypatch):
    monkeypatch.setattr(lyrics_routes, "service", LyricsService([RomanizingSource("lrclib", romanized=False)]))
    client = app_client()
    sign_in(client, "locked-pick@example.com")
    client.put("/api/preferences/track-offset", json={"track_id": "locked-pick", "offset_ms": 250})
    track = {"track_id": "locked-pick", "title": "Song", "artist": "Artist", "duration_ms": 200_000}
    monkeypatch.setattr(lyrics_routes, "set_track_offset", after_another_commit(set_track_offset))
    picked = client.post("/api/lyrics/choice", json={**track, "source": "lrclib", "song_id": "s1"})
    assert picked.status_code == 200 and picked.json()["track_offset_ms"] == 0
    assert client.get("/api/lyrics", params=track).json()["track_offset_ms"] == 0


def test_saving_preferences_survives_another_connections_commit(app_client, monkeypatch):
    client = app_client()
    sign_in(client, "locked-prefs@example.com")
    monkeypatch.setattr(preferences_routes, "update_preferences", after_another_commit(update_preferences))
    for value in (250, 500):  # the first one creates the row
        response = client.put("/api/preferences", json={"sync_offset_ms": value})
        assert response.status_code == 200 and response.json()["sync_offset_ms"] == value
    assert client.get("/api/preferences").json()["sync_offset_ms"] == 500


def test_the_first_read_creates_the_preferences_row_despite_another_connections_commit():
    user_id = new_user("locked-first-read@example.com")
    with Session(engine) as db:
        assert db.get(User, user_id)
        other_connection_writes(user_id)
        assert get_preferences(db, user_id).sync_offset_ms == 0
    with Session(engine) as db:
        assert db.get(UserPreferences, user_id) is not None


@pytest.mark.parametrize("row_exists", [True, False])
def test_reading_preferences_leaves_no_write_lock_behind(monkeypatch, row_exists):
    """The caller goes on to await lyrics providers with this session."""
    user_id = new_user(f"locked-after-read-{row_exists}@example.com")
    with Session(engine) as db:
        if row_exists:  # created by another request after this one looked
            real_get, calls = db.get, []

            def missing_at_first(model, key):
                calls.append(key)
                if len(calls) > 1:
                    return real_get(model, key)
                with Session(engine) as other:
                    other.add(UserPreferences(user_id=user_id))
                    other.commit()
                return None

            monkeypatch.setattr(db, "get", missing_at_first)
        get_preferences(db, user_id)
        other_connection_writes(user_id)  # would wait 5 s, then fail


def test_two_settings_saved_at_once_are_both_kept(monkeypatch):
    """The second writer waits for the first instead of being refused or undoing it."""
    user_id = new_user("locked-two-settings@example.com")

    def save(**patch):
        with Session(engine) as db:
            assert db.get(User, user_id)
            update_preferences(db, user_id, PreferencesUpdate(**patch))

    save(show_translation=False)
    writer = threading.Thread(target=save, kwargs={"show_translation": True})
    real_dump = PreferencesUpdate.model_dump

    def write_meanwhile(self, **kwargs):  # called after the row was read
        if self.sync_offset_ms is not None:
            writer.start()
            writer.join(0.5)
        return real_dump(self, **kwargs)

    monkeypatch.setattr(PreferencesUpdate, "model_dump", write_meanwhile)
    save(sync_offset_ms=250)
    writer.join(10)
    with Session(engine) as db:
        prefs = get_preferences(db, user_id)
        assert (prefs.show_translation, prefs.sync_offset_ms) == (True, 250)


def test_a_receivers_call_survives_a_commit_before_its_stamp(app_client, monkeypatch):
    client = app_client()
    user_id = sign_in(client, "locked-stamp@example.com")["id"]
    token, _ = FeedStore().create_token(user_id, "KTV")

    def now():  # asked between looking the token up and stamping it
        other_connection_writes(user_id)
        return time.time()

    monkeypatch.setattr(feed_store_module, "time", SimpleNamespace(time=now))
    response = client.get("/api/feed/v1/me", headers={"Authorization": f"Bearer {token}"})
    assert response.status_code == 200 and response.json()["token_name"] == "KTV"
    monkeypatch.undo()
    assert FeedStore().tokens(user_id)[0].last_used_at is not None


def test_a_receiver_is_let_in_when_its_stamp_cannot_be_written(monkeypatch):
    """Somebody holds the write lock for longer than SQLite waits (made short here)."""
    user_id = new_user("locked-no-stamp@example.com")
    store = FeedStore()
    token, _ = store.create_token(user_id, "KTV")
    impatient = impatient_engine()
    monkeypatch.setattr(feed_store_module, "engine", impatient)
    with Session(engine) as holder:
        begin_write(holder)
        assert store.user_for_token(token) == user_id
        assert store.tokens(user_id)[0].last_used_at is None
    assert store.user_for_token(token) == user_id  # the next call stamps it
    assert store.tokens(user_id)[0].last_used_at is not None
    impatient.dispose()


def test_a_recently_used_token_takes_no_write_lock(monkeypatch):
    user_id = new_user("locked-no-write@example.com")
    store = FeedStore()
    token, _ = store.create_token(user_id, "KTV")
    assert store.user_for_token(token) == user_id  # stamped
    monkeypatch.setattr(feed_store_module, "begin_write", lambda db: pytest.fail("took the write lock"))
    assert store.user_for_token(token) == user_id


def make_touch_due(user_id):
    with Session(engine) as db:
        for row in auth_service.list_sessions(db, user_id):
            row.last_seen_at = 0
            db.add(row)
        db.commit()


def last_seen(user_id):
    with Session(engine) as db:
        return [row.last_seen_at for row in auth_service.list_sessions(db, user_id)]


def test_the_daily_session_touch_survives_another_connections_commit(app_client):
    client = app_client()
    user_id = sign_in(client, "locked-touch@example.com")["id"]
    make_touch_due(user_id)
    with a_write_just_before("UPDATE authsession", user_id):
        response = client.get("/api/auth/me")
    assert response.status_code == 200 and response.json()["user"]["id"] == user_id
    assert "set-cookie" in response.headers
    assert all(at > 0 for at in last_seen(user_id))


def test_a_session_is_let_in_when_its_touch_cannot_be_written(caplog):
    user_id = new_user("locked-no-touch@example.com")
    with Session(engine) as db:
        token = auth_service.create_session(db, user_id, "dev")
    make_touch_due(user_id)
    impatient = impatient_engine()
    with Session(engine) as holder, Session(impatient) as db, caplog.at_level(logging.WARNING):
        begin_write(holder)
        user, _ = auth_service.resolve_session(db, token)
        assert user.id == user_id
    assert last_seen(user_id) == [0]
    assert "last use" in caplog.text
    assert token not in caplog.text and auth_service._hash(token)[:16] not in caplog.text
    with Session(impatient) as db:  # the next request touches it
        assert auth_service.resolve_session(db, token)[0].id == user_id
    assert last_seen(user_id)[0] > 0
    impatient.dispose()


def test_a_recently_seen_session_takes_no_write_lock(monkeypatch):
    user_id = new_user("locked-no-touch-due@example.com")
    with Session(engine) as db:
        token = auth_service.create_session(db, user_id, "dev")
        monkeypatch.setattr(auth_service, "begin_write", lambda db: pytest.fail("took the write lock"), raising=False)
        assert auth_service.resolve_session(db, token)[0].id == user_id


@pytest.mark.parametrize("statement", ["INSERT INTO trackmatch", "INSERT INTO usertracksource"])
def test_picking_cached_lyrics_survives_another_connections_commit(app_client, monkeypatch, statement):
    sources = [RomanizingSource(name, romanized=False) for name in ("lrclib", "netease")]
    monkeypatch.setattr(lyrics_routes, "service", LyricsService(sources))
    client = app_client()
    track_id = f"locked-cached-{statement[-5:]}"
    user_id = sign_in(client, f"{track_id}@example.com")["id"]
    client.get("/api/lyrics/song", params={"source": "lrclib", "song_id": "77"})  # the preview
    fetched = list(sources[0].fetch_calls)
    track = {"track_id": track_id, "title": "Song", "artist": "Artist", "duration_ms": 200_000}
    with a_write_just_before(statement, user_id):
        picked = client.post("/api/lyrics/choice", json={**track, "source": "lrclib", "song_id": "77", "wrong_source": "netease"})
    assert picked.status_code == 200 and picked.json()["song_id"] == "77"
    assert sources[0].fetch_calls == fetched  # it was cached
    with Session(engine) as db:
        assert db.get(TrackMatch, (track_id, "lrclib")).source_song_id == "77"
        assert db.get(TrackMatch, (track_id, "netease")).source_song_id == ""  # "wrong song here"


async def test_rereading_a_romanization_holds_no_snapshot_while_it_waits():
    user_id = new_user("locked-romanized@example.com")
    with Session(engine) as db:
        db.add(LyricsText(source="netease", song_id="locked-rom", lrc_text=CANTO_LRC, synced=True, tlyric_text="", romanized=None, fetched_at=0))
        db.commit()

        class Provider(RomanizingSource):
            async def fetch_raw_lyric(self, song_id):
                assert not db.in_transaction()
                other_connection_writes(user_id)
                return await super().fetch_raw_lyric(song_id)

        text = db.get(LyricsText, ("netease", "locked-rom"))
        provider = Provider("netease", romanized=True)
        assert await is_cantonese(db, {"netease": provider}, "", text)
        assert provider.fetch_calls == ["locked-rom"]
    with Session(engine) as db:
        assert db.get(LyricsText, ("netease", "locked-rom")).romanized is True


def test_a_cantonese_vote_survives_another_connections_commit(app_client, monkeypatch):
    monkeypatch.setattr(lyrics_routes, "service", LyricsService([RomanizingSource("lrclib", romanized=False)]))
    client = app_client()
    user_id = sign_in(client, "locked-vote@example.com")["id"]
    track = {"track_id": "locked-vote", "title": "Song", "artist": "Artist", "duration_ms": 200_000}
    for statement, vote in (("INSERT INTO cantonesevote", True), ("UPDATE cantonesevote", False)):
        with a_write_just_before(statement, user_id):
            response = client.put("/api/lyrics/cantonese", json={**track, "cantonese": vote})
        assert response.status_code == 200 and response.json()["cantonese"] is vote


def test_saving_feed_settings_survives_another_connections_commit():
    user_id = new_user("locked-feed-settings@example.com")
    for statement, budget in (("INSERT INTO feedsettings", 500), ("UPDATE feedsettings", 600)):
        with a_write_just_before(statement, user_id):
            FeedStore().update_settings(user_id, FeedSettingsUpdate(monthly_budget=budget))
        assert FeedStore().settings(user_id).monthly_budget == budget


@pytest.mark.parametrize("how", ["logout", "one of them", "everywhere"])
def test_signing_out_survives_another_connections_commit(app_client, how):
    here, there = app_client(), app_client()
    email = f"locked-{how.replace(' ', '-')}@example.com"
    user_id = sign_in(here, email)["id"]
    sign_in(there, email)
    cookies = dict(there.cookies)
    sid = auth_service.session_id_of_token(cookies[auth_service.COOKIE_NAME])
    with a_write_just_before("DELETE FROM authsession", user_id):
        if how == "logout":
            response = there.post("/api/auth/logout")
        elif how == "one of them":
            response = here.delete(f"/api/auth/sessions/{sid}")
        else:
            response = here.post("/api/auth/logout-everywhere")
    assert response.status_code == 200
    with Session(engine) as db:
        left = [auth_service.session_id(row) for row in auth_service.list_sessions(db, user_id)]
    assert sid not in left and len(left) == (0 if how == "everywhere" else 1)


def test_signing_out_an_unknown_session_leaves_no_write_lock_behind():
    user_id = new_user("locked-unknown-session@example.com")
    with Session(engine) as db:
        assert auth_service.delete_user_session(db, user_id, "nope") is False
        other_connection_writes(user_id)
