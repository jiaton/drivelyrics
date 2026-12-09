"""LRCLIB's adapter against a fake transport: what it keeps from search hits and /get."""

import httpx
import pytest

from app.lyrics import adapter

HITS = [
    {"id": 1, "trackName": "Timed", "artistName": "A", "duration": 200, "syncedLyrics": "[00:01.00]x", "plainLyrics": "x"},
    {"id": 2, "trackName": "Plain", "artistName": "A", "duration": 200, "syncedLyrics": None, "plainLyrics": "x"},
    {"id": 3, "trackName": "Tune", "artistName": "A", "duration": 200, "instrumental": True, "syncedLyrics": None, "plainLyrics": None},
    {"id": 4, "trackName": "Empty", "artistName": "A", "duration": 200, "syncedLyrics": None, "plainLyrics": None},
]


@pytest.fixture
def lrclib(monkeypatch):
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/api/search":
            return httpx.Response(200, json=HITS)
        song = int(request.url.path.rsplit("/", 1)[1])
        hit = next((h for h in HITS if h["id"] == song), None)
        return httpx.Response(200, json=hit) if hit else httpx.Response(404)

    real = httpx.AsyncClient
    monkeypatch.setattr(adapter.httpx, "AsyncClient", lambda **kw: real(transport=httpx.MockTransport(handler), **kw))
    return adapter.LrclibClient()


async def test_search_keeps_plain_only_hits_marked(lrclib):
    hits = await lrclib.search("x")
    assert [(h.song_id, h.synced) for h in hits] == [("1", True), ("2", False)]


async def test_fetch_falls_back_to_plain_lyrics(lrclib):
    assert (await lrclib.fetch_raw_lyric("1")).lrc == "[00:01.00]x"
    assert (await lrclib.fetch_raw_lyric("2")).lrc == "x"
    assert (await lrclib.fetch_raw_lyric("4")).lrc is None
    assert (await lrclib.fetch_raw_lyric("99")).lrc is None
