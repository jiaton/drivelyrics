"""The rest of test_db_locked.py's class: every other read-then-write, with another
connection committing right before the write. And what happens when the write lock can't
be had at all (held here for longer than a short busy timeout)."""

import threading
from collections import Counter
from contextlib import contextmanager

import pytest
from sqlalchemy.exc import OperationalError
from sqlmodel import Session, select

from app.auth import routes as auth_routes
from app.auth.models import AuthSession, User
from app.auth.ports import GitHubIdentity, GoogleIdentity
from app.auth.service import user_for_email
from app.core import db as core_db
from app.core.db import begin_write, engine
from app.feed import dispatch
from app.feed import service as feed_service
from app.feed.schemas import DeliveryResult
from app.feed.service import Stored, UserFeed
from app.feed.store import FeedStore
from app.lyrics import routes as lyrics_routes
from app.lyrics.models import LyricsText, TrackMatch, UserTrackSource
from app.lyrics.service import LyricsService
from app.recognize.models import RecognizerKey
from app.spotify import routes as spotify_routes
from app.spotify import service as spotify_service
from app.spotify.models import SpotifyToken
from app.spotify.ports import TokenBundle
from app.spotify.service import SpotifyAccounts, pending_states
from tests.conftest import sign_in
from tests.test_db_locked import a_write_just_before, impatient_engine, last_seen, make_touch_due, new_user
from tests.test_lyrics_service import FakeSource

HEX = "0123456789abcdef0123456789abcdef"
URL = "https://hook.example.com/x"
BUNDLE = TokenBundle("access", "refresh", 3600)
OTHER = BUNDLE.__class__("access2", "refresh2", 3600)


@pytest.fixture
def bystander():
    """Whose writes get in between."""
    return new_user(f"bystander-{threading.get_ident()}-{next(_n)}@example.com")


_n = iter(range(10_000))


@contextmanager
def the_write_lock_held(monkeypatch, *modules):
    impatient = impatient_engine()
    with monkeypatch.context() as patch, Session(engine) as holder:
        for module in modules:
            patch.setattr(module, "engine", impatient)
        begin_write(holder)
        yield
    impatient.dispose()


# --- feed ---------------------------------------------------------------------------


def test_webhook_changes(bystander):
    store, user_id = FeedStore(), new_user("locked-webhook@example.com")
    with a_write_just_before("INSERT INTO feedsettings", bystander):
        secret = store.set_webhook(user_id, URL)
    with a_write_just_before("UPDATE feedsettings", bystander):
        assert store.set_webhook(user_id, URL + "2") is None
    with a_write_just_before("UPDATE feedsettings", bystander):
        rotated = store.rotate_webhook_secret(user_id)
    assert rotated != secret and store.webhook(user_id).secret == rotated and store.webhook(user_id).url == URL + "2"
    with a_write_just_before("UPDATE feedsettings", bystander):
        store.pause_webhook(store.settings(user_id))
    assert store.webhook(user_id).paused
    with a_write_just_before("UPDATE feedsettings", bystander):
        store.clear_webhook(user_id)
    assert store.webhook(user_id) is None


def test_pausing_leaves_a_webhook_saved_meanwhile_on():
    store, user_id = FeedStore(), new_user("locked-pause-newer@example.com")
    store.set_webhook(user_id, URL)
    failing = store.settings(user_id)
    store.set_webhook(user_id, URL + "fixed")
    store.pause_webhook(failing)
    assert not store.webhook(user_id).paused


def test_revoking_a_token(bystander):
    store, user_id = FeedStore(), new_user("locked-revoke@example.com")
    (_, first), (_, second) = store.create_token(user_id, "a"), store.create_token(user_id, "b")
    with a_write_just_before("DELETE FROM feedtoken", bystander):
        assert store.revoke_token(user_id, first.id) == 1  # left
    assert store.revoke_token(user_id, first.id) is None
    assert store.revoke_token(bystander, second.id) is None  # not theirs
    assert store.revoke_token(user_id, second.id) == 0


class RefusingSender:
    async def deliver(self, url, secret, body, event_type):
        return DeliveryResult(ok=False, detail="HTTP 500")


def feed_with_a_failing_webhook(email):
    store, user_id = FeedStore(), new_user(email)
    store.set_webhook(user_id, URL)
    clock = iter(range(1_760_000_000_000, 1_770_000_000_000, 6_000))
    feed = UserFeed(user_id, store, RefusingSender(), Counter(), Stored.load(store, user_id), lambda: float(next(clock)))
    feed._webhook_failures = feed_service.WEBHOOK_PAUSE_AFTER - 1
    return feed, store


async def test_a_pause_that_cannot_be_saved_does_not_stop_the_scheduler(monkeypatch):
    feed, store = feed_with_a_failing_webhook("locked-pause@example.com")

    def locked(*_):
        raise OperationalError("UPDATE", {}, Exception("database is locked"))

    with monkeypatch.context() as patch:
        patch.setattr(FeedStore, "pause_webhook", locked)
        await feed._fetch("refresh", over_budget=True)  # raised: it ended the scheduler
    assert feed.last_event.delivered is False and not store.webhook(feed.user_id).paused
    await feed._fetch("refresh", over_budget=True)  # the next failure pauses it
    assert store.webhook(feed.user_id).paused and feed.webhook_state()[0] == "paused"


async def test_a_fetch_that_cannot_be_reserved_is_retried(monkeypatch):
    feed, store = feed_with_a_failing_webhook("locked-reserve@example.com")
    queue = feed.attach_receiver(1)
    with the_write_lock_held(monkeypatch, dispatch):
        await feed._fetch("opened", over_budget=False)
    assert queue.empty() and feed._blocked_until > 0
    assert feed._plan(feed._blocked_until - 1).reason == "retry"


# --- Spotify ------------------------------------------------------------------------


def test_spotify_app_and_token_changes(bystander):
    accounts, user_id = SpotifyAccounts(), new_user("locked-spotify@example.com")
    with a_write_just_before("INSERT INTO spotifyapp", bystander):
        accounts.save_app(user_id, HEX, HEX)
    for statement, bundle in (("INSERT INTO spotifytoken", BUNDLE), ("UPDATE spotifytoken", OTHER)):
        with a_write_just_before(statement, bystander):
            accounts.save_token(user_id, bundle)
    assert accounts.load_token(user_id)[:2] == ("access2", "refresh2")
    with a_write_just_before("UPDATE spotifytoken", bystander):
        accounts.expire_token(user_id)
    assert accounts.load_token(user_id)[2] == 0
    with a_write_just_before("DELETE FROM spotifytoken", bystander):
        accounts.drop_token(user_id, "refresh2")
    assert accounts.load_token(user_id) is None
    accounts.save_token(user_id, BUNDLE)
    with a_write_just_before("DELETE FROM spotifytoken", bystander):
        accounts.save_app(user_id, HEX[::-1], HEX)  # another app: its token goes
    assert accounts.status(user_id).client_id == HEX[::-1] and not accounts.status(user_id).connected
    with a_write_just_before("DELETE FROM spotifyapp", bystander):
        accounts.remove_app(user_id)
    assert not accounts.status(user_id).app_configured


def test_a_refresh_under_way_does_not_undo_what_the_user_did_meanwhile():
    accounts, user_id = SpotifyAccounts(), new_user("spotify-meanwhile@example.com")
    accounts.save_app(user_id, HEX, HEX)
    accounts.save_token(user_id, BUNDLE)
    accounts.refresh_token(user_id, "refresh", OTHER)
    assert accounts.load_token(user_id)[0] == "access2"
    accounts.refresh_token(user_id, "refresh", BUNDLE)  # exchanged for a link since replaced
    accounts.drop_token(user_id, "refresh")
    assert accounts.load_token(user_id)[0] == "access2"
    accounts.remove_app(user_id)
    accounts.refresh_token(user_id, "refresh2", BUNDLE)
    assert accounts.load_token(user_id) is None


@pytest.fixture
def linking(app_client, monkeypatch):
    """A signed-in browser coming back from Spotify's consent page."""

    class Exchange:
        async def exchange_code(self, creds, code, redirect_uri):
            return BUNDLE

    monkeypatch.setattr(spotify_routes, "client", Exchange())
    client = app_client()
    user_id = sign_in(client, f"locked-callback-{next(_n)}@example.com")["id"]
    client.put("/api/spotify/app", json={"client_id": HEX, "client_secret": HEX})

    def come_back():
        response = client.get(f"/api/spotify/callback?code=x&state={pending_states.issue(user_id)}", follow_redirects=False)
        return response.headers.get("location")

    return user_id, come_back


def test_linking_spotify(linking, bystander):
    user_id, come_back = linking
    with a_write_just_before("INSERT INTO spotifytoken", bystander):
        assert come_back() == "/?spotify=connected"
    assert SpotifyAccounts().load_token(user_id)[0] == "access"


def test_linking_spotify_while_the_database_stays_locked_says_so(linking, monkeypatch):
    user_id, come_back = linking
    with the_write_lock_held(monkeypatch, spotify_service):
        assert come_back() == "/?spotify=failed"  # not a 500 on a used-up code
    with Session(engine) as db:
        assert db.get(SpotifyToken, user_id) is None


# --- recognition key ----------------------------------------------------------------


def test_recognizer_key_changes(app_client, bystander):
    client = app_client()
    user_id = sign_in(client, "locked-recognizer@example.com")["id"]
    for statement, token in (("INSERT INTO recognizerkey", "a" * 32), ("UPDATE recognizerkey", "b" * 32)):
        with a_write_just_before(statement, bystander):
            assert client.put("/api/recognize/key", json={"token": token}).json()["hint"] == "…" + token[-4:]
    with a_write_just_before("DELETE FROM recognizerkey", bystander):
        assert client.delete("/api/recognize/key").status_code == 200
    with Session(engine) as db:
        assert db.get(RecognizerKey, user_id) is None


# --- signing in ---------------------------------------------------------------------


class Provider:
    def __init__(self, identity):
        self.identity = identity

    async def identify(self, code, redirect_uri):
        return self.identity


def provider_sign_in(client, monkeypatch, name, number, email):
    identity = GoogleIdentity(sub=number, email=email, email_verified=True, name="N") if name == "google" \
        else GitHubIdentity(id=number, email=email, name="N")
    monkeypatch.setattr(auth_routes, name, Provider(identity))
    return client.get(f"/api/auth/{name}/callback?code=x&state={auth_routes.oauth_states.issue('/feed')}", follow_redirects=False)


@pytest.mark.parametrize("name", ["google", "github"])
@pytest.mark.parametrize("statement", ["INSERT INTO users", "UPDATE users", "INSERT INTO authsession"])
def test_signing_in_with_a_provider(app_client, monkeypatch, bystander, name, statement):
    client, number = app_client(), str(next(_n))
    email = f"locked-{name}-{number}@example.com"
    if statement == "UPDATE users":
        new_user(email)  # an account made some other way, linked now
    with a_write_just_before(statement, bystander):
        response = provider_sign_in(client, monkeypatch, name, number, email)
    assert response.headers["location"] == "/feed"
    assert client.get("/api/auth/me").json()["user"]["email"] == email


@pytest.mark.parametrize("name", ["google", "github"])
def test_a_provider_sign_in_while_the_database_stays_locked_fails_politely(app_client, monkeypatch, name):
    client = app_client()
    with the_write_lock_held(monkeypatch, core_db):
        response = provider_sign_in(client, monkeypatch, name, "1", f"locked-out-{name}@example.com")
    assert response.headers["location"] == "/?signin=failed"


@pytest.mark.parametrize("statement", ["INSERT INTO users", "INSERT INTO authsession"])
def test_signing_in_by_email(app_client, bystander, statement):
    client, email = app_client(), f"locked-mail-{next(_n)}@example.com"
    with a_write_just_before(statement, bystander):
        assert sign_in(client, email)["email"] == email
    with Session(engine) as db:
        user = db.exec(select(User).where(User.email == email)).one()
        assert len(db.exec(select(AuthSession).where(AuthSession.user_id == user.id)).all()) == 1


def test_two_first_sign_ins_with_one_email_at_once_get_one_account():
    new_user("locked-twins-other@example.com")  # the tables exist
    email, ids = "locked-twins@example.com", []

    def sign_in_once():
        with Session(engine) as db:
            ids.append(user_for_email(db, email).id)

    second = threading.Thread(target=sign_in_once)

    def meanwhile(_conn, _cursor, sql, *_):
        if sql.startswith("INSERT INTO users") and second.ident is None:
            second.start()
            second.join(0.5)

    core_db.event.listen(engine, "before_cursor_execute", meanwhile)
    try:
        sign_in_once()
    finally:
        core_db.event.remove(engine, "before_cursor_execute", meanwhile)
    second.join(10)
    assert len(ids) == 2 and ids[0] == ids[1]


def test_requests_are_answered_while_the_daily_touch_cannot_be_written(app_client, monkeypatch):
    """The touch is rolled back then, which expires everything its session had loaded."""
    client = app_client()
    user_id = sign_in(client, "locked-touch-skipped@example.com")["id"]
    client.get("/api/preferences")  # the row exists
    make_touch_due(user_id)
    with the_write_lock_held(monkeypatch, core_db):
        me = client.get("/api/auth/me")
        assert me.status_code == 200 and me.json()["user"]["id"] == user_id
        assert client.get("/api/preferences").status_code == 200  # user.id, in a sync route
        assert client.get("/api/now-playing/sources").status_code == 200
        assert client.get("/api/admin/stats").status_code == 403  # user.role
    assert last_seen(user_id) == [0]


# --- lyrics -------------------------------------------------------------------------


def track(name):
    return {"track_id": f"locked-{name}", "title": "Song", "artist": "Artist", "duration_ms": 200_000}


@pytest.mark.parametrize("statement", ["INSERT INTO lyricstext", "INSERT INTO trackmatch"])
def test_an_automatic_match_is_saved(app_client, monkeypatch, bystander, statement):
    name = f"auto-{statement[-5:]}"
    source = FakeSource("lrclib")
    source.hits[0].song_id = name
    monkeypatch.setattr(lyrics_routes, "service", LyricsService([source]))
    client = app_client()
    sign_in(client, f"locked-{name}@example.com")
    with a_write_just_before(statement, bystander):
        response = client.get("/api/lyrics", params=track(name))
    assert response.status_code == 200 and response.json()["song_id"] == name
    with Session(engine) as db:
        assert db.get(TrackMatch, (f"locked-{name}", "lrclib")).source_song_id == name


def test_lyrics_are_shown_even_if_they_cannot_be_saved(app_client, monkeypatch):
    source = FakeSource("lrclib")
    source.hits[0].song_id = "unsaved"
    monkeypatch.setattr(lyrics_routes, "service", LyricsService([source]))
    client = app_client()
    sign_in(client, "locked-unsaved@example.com")
    client.get("/api/preferences")  # the row exists
    with the_write_lock_held(monkeypatch, core_db):
        response = client.get("/api/lyrics", params=track("unsaved"))
    assert response.status_code == 200 and response.json()["lines"]
    with Session(engine) as db:
        assert db.get(TrackMatch, ("locked-unsaved", "lrclib")) is None


@pytest.mark.parametrize("path", ["lyrics", "song"])
def test_two_lookups_fetching_the_same_song_at_once(app_client, monkeypatch, path):
    song_id = {"lyrics": "70001", "song": "70002"}[path]

    class Overtaken(FakeSource):
        async def fetch_raw_lyric(self, wanted):
            with Session(engine) as other:
                other.add(LyricsText(source="lrclib", song_id=wanted, lrc_text=self.lrc, synced=True, tlyric_text="", romanized=False, fetched_at=0))
                other.commit()
            return await super().fetch_raw_lyric(wanted)

    source = Overtaken("lrclib")
    source.hits[0].song_id = song_id
    monkeypatch.setattr(lyrics_routes, "service", LyricsService([source]))
    client = app_client()
    sign_in(client, f"locked-same-{path}@example.com")
    if path == "lyrics":
        response = client.get("/api/lyrics", params=track("same"))
    else:
        response = client.get("/api/lyrics/song", params={"source": "lrclib", "song_id": song_id})
    assert response.status_code == 200 and response.json()["song_id"] == song_id


# --- account deletion ---------------------------------------------------------------


@pytest.mark.parametrize("statement", ["DELETE FROM usertracksource", "DELETE FROM feedtoken", "DELETE FROM users"])
def test_deleting_an_account(app_client, bystander, statement):
    client = app_client()
    user_id = sign_in(client, f"locked-delete-{statement[-5:]}@example.com")["id"]
    client.get("/api/preferences")
    client.post("/api/feed/tokens", json={"name": "KTV"})
    with Session(engine) as db:
        db.add(UserTrackSource(user_id=user_id, spotify_track_id="x", source="netease", updated_at=0))
        db.commit()
    with a_write_just_before(statement, bystander):
        assert client.delete("/api/account").status_code == 200
    with Session(engine) as db:
        assert db.get(User, user_id) is None


def test_an_account_deletion_that_fails_half_way_deletes_nothing(app_client, monkeypatch):
    from app.account import service as account_service

    client = app_client()
    sign_in(client, "locked-delete-half@example.com")
    client.put("/api/preferences", json={"sync_offset_ms": 250})
    client.post("/api/feed/tokens", json={"name": "KTV"})

    def fail(db, user_id):
        raise RuntimeError("disk full")

    with monkeypatch.context() as patch:
        patch.setattr(account_service, "delete_user", fail)
        with pytest.raises(RuntimeError):
            client.delete("/api/account")
    assert client.get("/api/preferences").json()["sync_offset_ms"] == 250
    assert len(client.get("/api/feed/tokens").json()["tokens"]) == 1
