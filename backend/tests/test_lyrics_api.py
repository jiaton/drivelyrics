from app.lyrics import routes
from app.lyrics.service import LyricsService
from tests.conftest import sign_in
from tests.test_lyrics_service import RomanizingSource

TRACK = {"track_id": "api-track", "title": "Song", "artist": "Artist", "duration_ms": 200000}


def test_jyutping_preference_round_trips(app_client):
    a = app_client()
    sign_in(a, "jp-pref@example.com")
    assert a.get("/api/preferences").json()["show_jyutping"] is False
    assert a.put("/api/preferences", json={"show_jyutping": True}).json()["show_jyutping"] is True


def test_marking_a_track_cantonese_is_shared(app_client, monkeypatch):
    monkeypatch.setattr(routes, "service", LyricsService([RomanizingSource("lrclib", romanized=False)]))
    a, b = app_client(), app_client()
    sign_in(a, "jp-a@example.com")
    sign_in(b, "jp-b@example.com")
    assert a.get("/api/lyrics", params=TRACK).json()["cantonese"] is False

    marked = a.put("/api/lyrics/cantonese", json={**TRACK, "cantonese": True}).json()
    assert marked["cantonese"] and marked["romanization_lines"][0]["text"].startswith("laan4")
    assert b.get("/api/lyrics", params=TRACK).json()["cantonese"] is True


def test_search_is_rate_limited_per_user(app_client, monkeypatch):
    monkeypatch.setattr(routes, "service", LyricsService([RomanizingSource("lrclib", romanized=False)]))
    a, b = app_client(), app_client()
    sign_in(a, "search-a@example.com")
    sign_in(b, "search-b@example.com")
    first = a.get("/api/lyrics/search", params={"q": "Song"})
    assert first.status_code == 200 and first.json()["results"][0]["song_id"] == "s1"
    assert a.get("/api/lyrics/search", params={"q": "Song"}).status_code == 429
    assert b.get("/api/lyrics/search", params={"q": "Song"}).status_code == 200  # per user


def test_song_ids_are_validated(app_client):
    a = app_client()
    sign_in(a, "song-id@example.com")
    assert a.get("/api/lyrics/song", params={"source": "lrclib", "song_id": "../x"}).status_code == 422


def test_two_camps_voting_leave_bystanders_with_the_guess(app_client, monkeypatch):
    monkeypatch.setattr(routes, "service", LyricsService([RomanizingSource("lrclib", romanized=False)]))
    a, b, c = app_client(), app_client(), app_client()
    for client, email in ((a, "camp-a@example.com"), (b, "camp-b@example.com"), (c, "bystander@example.com")):
        sign_in(client, email)
    track = {**TRACK, "track_id": "contested"}
    assert a.put("/api/lyrics/cantonese", json={**track, "cantonese": True}).json()["cantonese"] is True
    assert b.put("/api/lyrics/cantonese", json={**track, "cantonese": False}).json()["cantonese"] is False
    assert a.get("/api/lyrics", params=track).json()["cantonese"] is True  # each keeps their own
    assert c.get("/api/lyrics", params=track).json()["cantonese"] is False  # 1 : 1 → the guess


def test_untimed_lyrics_can_be_previewed_and_picked(app_client, monkeypatch):
    from tests.test_lyrics_service import PLAIN, FakeSource

    netease = FakeSource("netease", lrc=PLAIN)
    netease.hits = [netease.hits[0].__class__("123", "Song", ["Artist"], 200_000, source="netease")]
    monkeypatch.setattr(routes, "service", LyricsService([netease]))
    a, b = app_client(), app_client()
    sign_in(a, "plain-a@example.com")
    sign_in(b, "plain-b@example.com")
    assert a.get("/api/lyrics", params=TRACK).json()["lines"] == []  # automatic: none

    preview = a.get("/api/lyrics/song", params={"source": "netease", "song_id": "123"}).json()
    assert preview["synced"] is False and preview["lines"][0] == {"t": 0, "text": "First invented line"}
    [candidate] = a.get("/api/lyrics/candidates", params=TRACK).json()["candidates"]
    assert candidate["synced"] is False  # known since the preview

    picked = a.post("/api/lyrics/choice", json={**TRACK, "source": "netease", "song_id": "123"})
    assert picked.status_code == 200 and picked.json()["synced"] is False and picked.json()["manual"] is True
    shown = b.get("/api/lyrics", params=TRACK).json()
    assert shown["synced"] is False and shown["song_id"] == "123"


def test_a_song_with_no_lyrics_at_all_is_422(app_client, monkeypatch):
    from tests.test_lyrics_service import FakeSource

    monkeypatch.setattr(routes, "service", LyricsService([FakeSource("netease", lrc=None)]))
    a = app_client()
    sign_in(a, "nolyrics@example.com")
    assert a.get("/api/lyrics/song", params={"source": "netease", "song_id": "9"}).status_code == 422
    assert a.post("/api/lyrics/choice", json={**TRACK, "source": "netease", "song_id": "9"}).status_code == 422
