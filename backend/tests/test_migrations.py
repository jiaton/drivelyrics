import sqlite3

import pytest
from sqlalchemy import create_engine, text
from sqlmodel import Session, select

from app.auth.models import User

from app.core import migrations
from app.core.crypto import decrypt

V0_SCHEMA = """
CREATE TABLE spotifytoken (id INTEGER PRIMARY KEY, access_token VARCHAR NOT NULL, refresh_token VARCHAR NOT NULL, expires_at FLOAT NOT NULL);
CREATE TABLE userpreferences (id INTEGER PRIMARY KEY, show_translation BOOLEAN NOT NULL, show_album_art BOOLEAN NOT NULL, keep_screen_awake BOOLEAN NOT NULL);
CREATE TABLE lyricscache (cache_key VARCHAR PRIMARY KEY, title VARCHAR, artist VARCHAR, lrc_text VARCHAR, source VARCHAR, fetched_at FLOAT, tlyric_text TEXT NOT NULL DEFAULT '', source_song_id TEXT NOT NULL DEFAULT '', match_version INTEGER NOT NULL DEFAULT 0);
INSERT INTO spotifytoken VALUES (1, 'old-access', 'old-refresh', 1234.5);
INSERT INTO userpreferences VALUES (1, 1, 0, 1);
INSERT INTO lyricscache VALUES ('a::b::1', 'a', 'b', '[00:01.00]x', 'netease', 0, '', '', 2);
"""


def _v0_db(tmp_path):
    path = tmp_path / "v0.db"
    conn = sqlite3.connect(path)
    conn.executescript(V0_SCHEMA)
    conn.close()
    return create_engine(f"sqlite:///{path}")


def test_single_user_data_moves_to_the_owner(tmp_path):
    engine = _v0_db(tmp_path)

    migrations.migrate(engine)

    with engine.connect() as conn:
        assert conn.execute(text("PRAGMA user_version")).scalar_one() == len(migrations.STEPS)
        user = conn.execute(text("SELECT id, email, role FROM users")).one()
        assert user.email == "owner@example.com" and user.role == "admin"
        app = conn.execute(text("SELECT user_id, client_id, client_secret_enc FROM spotifyapp")).one()
        assert (app.user_id, app.client_id) == (user.id, "legacy-client-id")
        assert decrypt(app.client_secret_enc) == "legacy-client-secret"
        token = conn.execute(text("SELECT * FROM spotifytoken")).one()
        assert decrypt(token.access_token_enc) == "old-access"
        assert decrypt(token.refresh_token_enc) == "old-refresh"
        assert token.expires_at == 1234.5
        prefs = conn.execute(text("SELECT * FROM userpreferences")).one()
        assert (prefs.user_id, prefs.show_translation, prefs.show_album_art, prefs.keep_screen_awake) == (user.id, 1, 0, 1)
        tables = {r[0] for r in conn.execute(text("SELECT name FROM sqlite_master WHERE type='table'"))}
        assert "lyricscache" not in tables and "trackmatch" in tables


def test_migrate_is_idempotent(tmp_path):
    engine = _v0_db(tmp_path)
    migrations.migrate(engine)
    migrations.migrate(engine)
    with engine.connect() as conn:
        assert conn.execute(text("SELECT COUNT(*) FROM users")).scalar_one() == 1


def test_fresh_database_gets_the_current_schema(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'fresh.db'}")
    migrations.migrate(engine)
    with engine.connect() as conn:
        assert conn.execute(text("SELECT COUNT(*) FROM users")).scalar_one() == 0


def test_refuses_to_drop_a_link_it_cannot_assign(tmp_path, monkeypatch):
    engine = _v0_db(tmp_path)
    monkeypatch.setattr(migrations.settings, "owner_email", "")
    with pytest.raises(RuntimeError):
        migrations.migrate(engine)
    with engine.connect() as conn:  # rolled back: the old token is still there
        assert conn.execute(text("SELECT access_token FROM spotifytoken")).scalar_one() == "old-access"


V1_TRACKMATCH = """
CREATE TABLE trackmatch (spotify_track_id VARCHAR PRIMARY KEY, title VARCHAR NOT NULL, artist VARCHAR NOT NULL, source VARCHAR NOT NULL, source_song_id VARCHAR NOT NULL, match_version INTEGER NOT NULL, manual BOOLEAN NOT NULL, chosen_by INTEGER, updated_at FLOAT NOT NULL);
INSERT INTO trackmatch VALUES ('t-picked', 'A', 'B', 'netease', '42', 3, 1, 1, 0);
INSERT INTO trackmatch VALUES ('t-none', 'C', 'D', '', '', 3, 0, NULL, 0);
CREATE TABLE userpreferences (user_id INTEGER PRIMARY KEY, show_translation BOOLEAN NOT NULL, show_album_art BOOLEAN NOT NULL, keep_screen_awake BOOLEAN NOT NULL);
INSERT INTO userpreferences VALUES (1, 1, 1, 1);
PRAGMA user_version = 1;
"""


def test_v2_keys_matches_per_source_and_keeps_manual_picks(tmp_path):
    path = tmp_path / "v1.db"
    conn = sqlite3.connect(path)
    conn.executescript(V1_TRACKMATCH)
    conn.close()
    engine = create_engine(f"sqlite:///{path}")

    migrations.migrate(engine)

    with engine.connect() as conn:
        assert conn.execute(text("PRAGMA user_version")).scalar_one() == len(migrations.STEPS)
        rows = conn.execute(text("SELECT spotify_track_id, source, source_song_id, manual FROM trackmatch")).all()
        assert [tuple(r) for r in rows] == [("t-picked", "netease", "42", 1)]  # "found nothing" rows re-search
        assert conn.execute(text("SELECT lyrics_source FROM userpreferences")).scalar_one() == "auto"


def test_v3_forgets_stored_profile_pictures(tmp_path):
    path = tmp_path / "v2.db"
    conn = sqlite3.connect(path)
    conn.executescript("""
CREATE TABLE users (id INTEGER PRIMARY KEY, email VARCHAR NOT NULL, google_sub VARCHAR, name VARCHAR NOT NULL, picture_url VARCHAR NOT NULL, role VARCHAR NOT NULL, created_at FLOAT NOT NULL);
INSERT INTO users VALUES (1, 'a@example.com', 'sub', 'A', 'https://lh3.googleusercontent.com/x', 'admin', 0);
PRAGMA user_version = 2;
""")
    conn.close()
    engine = create_engine(f"sqlite:///{path}")
    migrations.migrate(engine)
    with engine.connect() as c:
        assert c.execute(text("SELECT picture_url FROM users")).scalar_one() == ""


def test_v4_adds_jyutping_preference_and_marks_lrclib_unromanized(tmp_path):
    path = tmp_path / "v3.db"
    conn = sqlite3.connect(path)
    conn.executescript("""
CREATE TABLE userpreferences (user_id INTEGER PRIMARY KEY, show_translation BOOLEAN NOT NULL, show_album_art BOOLEAN NOT NULL, keep_screen_awake BOOLEAN NOT NULL, lyrics_source VARCHAR NOT NULL DEFAULT 'auto');
CREATE TABLE lyricstext (source VARCHAR NOT NULL, song_id VARCHAR NOT NULL, lrc_text VARCHAR NOT NULL, tlyric_text VARCHAR NOT NULL, fetched_at FLOAT NOT NULL, PRIMARY KEY (source, song_id));
INSERT INTO userpreferences VALUES (1, 1, 1, 1, 'auto');
INSERT INTO lyricstext VALUES ('netease', '1', '[00:01.00]x', '', 0), ('lrclib', '2', '[00:01.00]y', '', 0);
PRAGMA user_version = 3;
""")
    conn.close()
    engine = create_engine(f"sqlite:///{path}")
    migrations.migrate(engine)
    with engine.connect() as c:
        assert c.execute(text("SELECT show_jyutping FROM userpreferences")).scalar_one() == 0
        rows = c.execute(text("SELECT source, romanized FROM lyricstext ORDER BY source")).all()
        assert [tuple(r) for r in rows] == [("lrclib", 0), ("netease", None)]  # NetEase: re-read when needed
        assert "cantonesevote" in {r[0] for r in c.execute(text("SELECT name FROM sqlite_master WHERE type='table'"))}


def test_v5_turns_shared_marks_into_votes(tmp_path):
    path = tmp_path / "v4.db"
    conn = sqlite3.connect(path)
    conn.executescript("""
CREATE TABLE users (id INTEGER PRIMARY KEY, email VARCHAR NOT NULL, google_sub VARCHAR, name VARCHAR NOT NULL, picture_url VARCHAR NOT NULL, role VARCHAR NOT NULL, created_at FLOAT NOT NULL);
INSERT INTO users VALUES (1, 'a@example.com', 'sub', 'A', '', 'user', 0);
CREATE TABLE trackcantonese (spotify_track_id VARCHAR PRIMARY KEY, cantonese BOOLEAN NOT NULL, set_by INTEGER, updated_at FLOAT NOT NULL);
INSERT INTO trackcantonese VALUES ('t1', 1, 1, 5), ('t2', 0, NULL, 6);
PRAGMA user_version = 4;
""")
    conn.close()
    engine = create_engine(f"sqlite:///{path}")
    migrations.migrate(engine)
    with engine.connect() as c:
        assert [tuple(r) for r in c.execute(text("SELECT user_id, spotify_track_id, cantonese FROM cantonesevote"))] == [(1, "t1", 1)]
        assert "trackcantonese" not in {r[0] for r in c.execute(text("SELECT name FROM sqlite_master WHERE type='table'"))}


def test_v6_adds_source_and_offset_preferences(tmp_path):
    path = tmp_path / "v5.db"
    conn = sqlite3.connect(path)
    conn.executescript("""
CREATE TABLE userpreferences (user_id INTEGER PRIMARY KEY, show_translation BOOLEAN NOT NULL, show_album_art BOOLEAN NOT NULL, keep_screen_awake BOOLEAN NOT NULL, lyrics_source VARCHAR NOT NULL DEFAULT 'auto', show_jyutping BOOLEAN NOT NULL DEFAULT 0);
INSERT INTO userpreferences VALUES (1, 1, 1, 1, 'auto', 0);
PRAGMA user_version = 5;
""")
    conn.close()
    engine = create_engine(f"sqlite:///{path}")
    migrations.migrate(engine)
    with engine.connect() as c:
        assert tuple(c.execute(text("SELECT now_playing_source, sync_offset_ms FROM userpreferences")).one()) == ("spotify", 0)
        tables = {r[0] for r in c.execute(text("SELECT name FROM sqlite_master WHERE type='table'"))}
        assert {"feedtoken", "feedsettings", "feedusage"} <= tables


def test_v8_marks_untimed_lyrics_and_drops_empty_lrclib_rows(tmp_path):
    path = tmp_path / "v7.db"
    conn = sqlite3.connect(path)
    conn.executescript("""
CREATE TABLE lyricstext (source VARCHAR NOT NULL, song_id VARCHAR NOT NULL, lrc_text VARCHAR NOT NULL, tlyric_text VARCHAR NOT NULL, romanized BOOLEAN, fetched_at FLOAT NOT NULL, PRIMARY KEY (source, song_id));
INSERT INTO lyricstext VALUES ('netease', 'timed', '[00:01.00]one
[00:05.00]two', '', 0, 0);
INSERT INTO lyricstext VALUES ('netease', 'plain', '作词 : Someone
one
two', '', 0, 0);
INSERT INTO lyricstext VALUES ('netease', 'zeros', '[00:00.00]one
[00:00.00]two', '', 0, 0);
INSERT INTO lyricstext VALUES ('netease', 'none', '', '', 0, 0);
INSERT INTO lyricstext VALUES ('lrclib', 'none', '', '', 0, 0);
PRAGMA user_version = 7;
""")
    conn.close()
    engine = create_engine(f"sqlite:///{path}")
    migrations.migrate(engine)
    with engine.connect() as c:
        rows = dict(c.execute(text("SELECT source || ':' || song_id, synced FROM lyricstext")).all())
    # Timed stays synced; untimed text and all-at-zero LRC become plain; NetEase's empty
    # row is a real "no lyrics", LRCLIB's is re-read (it may have plain lyrics).
    assert rows == {"netease:timed": 1, "netease:plain": 0, "netease:zeros": 0, "netease:none": 1}


def test_v9_creates_rooms_and_dispatch_without_resetting_feed_usage(tmp_path):
    from app.feed.models import FeedSettings, FeedUsage

    engine = create_engine(f"sqlite:///{tmp_path / 'v8.db'}")
    with engine.begin() as conn:
        User.__table__.create(conn)
        FeedSettings.__table__.create(conn)
        FeedUsage.__table__.create(conn)
        conn.exec_driver_sql("PRAGMA user_version = 8")
    with Session(engine) as db:
        db.add(User(id=1, email="room-owner@example.com", created_at=0))
        db.add(FeedSettings(user_id=1, hourly_cap=7))
        db.add(FeedUsage(user_id=1, month="2026-11", fetches=42))
        db.commit()

    migrations.migrate(engine)
    migrations.migrate(engine)
    with Session(engine) as db:
        from app.feed.models import FeedDispatch
        from app.rooms.models import Room

        assert db.get(FeedSettings, 1).hourly_cap == 7
        assert db.get(FeedUsage, (1, "2026-11")).fetches == 42
        assert db.get(FeedDispatch, 1) is None
        assert db.exec(select(Room)).all() == []
