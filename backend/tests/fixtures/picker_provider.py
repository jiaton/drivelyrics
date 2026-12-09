"""Loopback-only lyrics provider for the picker preview's browser check (invented lyrics).

One NetEase-shaped source: a long timed song (a line every 6 s), a short version of it
whose lyrics end at 0:40, and an untimed one. LRCLIB's search finds nothing.
"""

import argparse
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

ARTIST = [{"name": "Paper Boats"}]
SONGS = [
    {"id": 301, "name": "Harbor Lanterns", "artists": ARTIST, "duration": 180_000},
    {"id": 302, "name": "Harbor Lanterns (Short Mix)", "artists": ARTIST, "duration": 180_000},
    {"id": 303, "name": "Harbor Lanterns (Demo)", "artists": ARTIST, "duration": 180_000},
]
WORDS = ["lantern", "harbor", "ferry", "paper", "tide", "evening", "rope", "gull", "pier", "sail"]
# "Line 01 — lantern on the tide", … invented, numbered so a check can name each line.
LINES = [f"Line {i + 1:02} — {WORDS[i % 10]} on the {WORDS[(i * 3 + 4) % 10]}" for i in range(28)]
TRANSLATIONS = [f"第 {i + 1} 句" for i in range(28)]


def at(i: int) -> int:  # line i at 2 s + 6 s each: line 1 at 0:02, line 28 at 2:44
    return 2 + 6 * i


def lrc(lines: list[str], times: list[int]) -> str:
    return "\n".join(f"[{t // 60:02}:{t % 60:02}.00]{line}" for t, line in zip(times, lines))


def lyric(song_id: str) -> dict | None:
    times = [at(i) for i in range(len(LINES))]
    if song_id == "301":
        return {"lrc": {"lyric": lrc(LINES, times)}, "tlyric": {"lyric": lrc(TRANSLATIONS, times)}}
    if song_id == "302":  # ends at 0:38
        return {"lrc": {"lyric": lrc(LINES[:7], times[:7])}}
    if song_id == "303":  # no timing at all
        return {"lrc": {"lyric": "\n".join(LINES)}}
    return None


def fixture(path: str) -> tuple[int, object]:
    url = urlsplit(path)
    params = parse_qs(url.query)
    if url.path == "/search":
        return 200, {"result": {"songs": SONGS}}
    if url.path == "/api/search":
        return 200, []
    if url.path == "/lyric":
        body = lyric(params.get("id", [""])[0])
        if body:
            return 200, body
    return 404, {}


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        status, content = fixture(self.path)
        body = json.dumps(content).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=18373)
    args = parser.parse_args()
    with ThreadingHTTPServer(("127.0.0.1", args.port), Handler) as server:
        server.serve_forever()
