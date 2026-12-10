"""Loopback-only lyrics provider for the rooms and lyrics-wheel browser tests.

A search whose keywords mention "wheel" gets two long songs instead (the wheel test
scrolls them): one timed, one without timing. One mentioning "cantonese" gets an
invented Cantonese song with an English translation (both Translation and Jyutping
chips on the search screen, for the header width checks)."""

import argparse
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

SONGS = [
    {"id": 101, "name": "Harbor Lanterns", "artists": [{"name": "Paper Boats"}], "duration": 120_000},
    {"id": 202, "name": "Evening Ferry", "artists": [{"name": "Paper Boats"}], "duration": 120_000},
]
LYRICS = {
    "101": ["Blue lanterns wake", "Paper boats are turning", "Light across the bay", "The harbor stays awake"],
    "202": ["The evening ferry leaves", "Lanterns mark the shore", "We count the lights together", "One more boat returns"],
}
WHEEL_SONGS = [
    {"id": 303, "name": "Wheel Of Lanterns", "artists": [{"name": "Paper Boats"}], "duration": 120_000},
    {"id": 404, "name": "Plain Wheel Song", "artists": [{"name": "Paper Boats"}], "duration": 120_000},
]
WHEEL_LINES = [f"Lantern line {n}" for n in range(1, 25)]  # cues every 4 s from 1 s
CANTONESE_SONGS = [{"id": 505, "name": "海港燈籠", "artists": [{"name": "紙船樂隊"}], "duration": 120_000}]
LYRICS["505"] = ["佢嘅燈籠仲未熄", "我哋行咗好遠", "冇人知海港幾深", "燈光照返屋企"]
TRANSLATIONS = {
    "505": ["Their lanterns are still lit", "We have walked a long way", "Nobody knows how deep the harbour is", "The lights shine us home"],
    "101": ["蓝灯笼亮起来", "纸船转过弯", "灯光越过海湾", "港口还未入睡"],
    "202": ["晚班渡轮出发", "岸边亮起灯笼", "我们一起数灯光", "又一艘船回来了"],
}


def timed(lines: list[str]) -> str:
    return "\n".join(f"[{sec // 60:02}:{sec % 60:02}.00]{line}" for sec, line in zip((1, 20, 25, 90), lines))


def fixture(path: str) -> tuple[int, object]:
    url = urlsplit(path)
    params = parse_qs(url.query)
    if url.path == "/search":
        wheel = "wheel" in params.get("keywords", [""])[0].lower()
        keywords = params.get("keywords", [""])[0].lower()
        if "cantonese" in keywords:
            return 200, {"result": {"songs": CANTONESE_SONGS}}
        return 200, {"result": {"songs": WHEEL_SONGS if wheel else SONGS}}
    if url.path == "/api/search":
        return 200, []
    if url.path == "/lyric":
        song_id = params.get("id", [""])[0]
        if song_id == "303":
            cues = (f"[{(1 + 4 * i) // 60:02}:{(1 + 4 * i) % 60:02}.00]{line}" for i, line in enumerate(WHEEL_LINES))
            return 200, {"lrc": {"lyric": "\n".join(cues)}}
        if song_id == "404":
            return 200, {"lrc": {"lyric": "\n".join(f"Plain line {n}" for n in range(1, 25))}}
        if song_id in LYRICS:
            return 200, {
                "lrc": {"lyric": timed(LYRICS[song_id])},
                "tlyric": {"lyric": timed(TRANSLATIONS[song_id])},
            }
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


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=18372)
    args = parser.parse_args()
    with ThreadingHTTPServer(("127.0.0.1", args.port), Handler) as server:
        server.serve_forever()
