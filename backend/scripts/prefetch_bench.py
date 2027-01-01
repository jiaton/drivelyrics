"""Benchmark backend for the next-track prefetch: the real app, with Spotify and both
lyrics providers faked in the same process. Never talks to Spotify, NetEase or LRCLIB.

    env -i PATH="$PATH" DATABASE_PATH=/dev/shm/…/lyric.db ENCRYPTION_KEY=… DEV_LOGIN=true \\
      OWNER_EMAIL=bench@example.com PUBLIC_BASE_URL=http://localhost:16471 \\
      python scripts/prefetch_bench.py --port 16472 [--no-prefetch]

Then `frontend/scripts/prefetch-e2e.mjs` drives a browser against a Vite preview that
proxies /api here (see that script). Bench-only routes, under /api/__bench/ so the
preview's proxy passes them:
- POST /api/__bench/link        links the signed-in user to the fake Spotify app
- POST /api/__bench/play {i}    makes track i the one playing, from 0:00
- GET  /api/__bench/stats       Spotify requests by endpoint, provider requests
- /api/__bench/spotify/…        the fake Spotify Web API (currently-playing, queue)
- /api/__bench/netease/…        a NetEase-like provider with NetEase's measured latency
- /api/__bench/lrclib/…         an LRCLIB that knows none of the songs

Provider latency defaults: search 850 ms, lyric 700 ms — the production NetEase
sidecar measured from the backend container, 2026-12-13 (6 uncached queries: search
777–1368 ms, lyric 695–774 ms). Override with --search-ms / --lyric-ms / --lrclib-ms.
"""

import argparse
import asyncio
import os
import sys
import time
from collections import Counter
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument("--port", type=int, required=True)
parser.add_argument("--no-prefetch", action="store_true", help="the behaviour before the prefetch (baseline)")
parser.add_argument("--search-ms", type=int, default=850)
parser.add_argument("--lyric-ms", type=int, default=700)
parser.add_argument("--lrclib-ms", type=int, default=300)
args = parser.parse_args()

base = f"http://127.0.0.1:{args.port}/api/__bench"
os.environ["NETEASE_API_BASE_URL"] = f"{base}/netease"
os.environ["LRCLIB_BASE_URL"] = f"{base}/lrclib"
sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import uvicorn  # noqa: E402
from fastapi import Depends, Request  # noqa: E402
from fastapi.responses import JSONResponse, Response  # noqa: E402
from starlette.concurrency import run_in_threadpool  # noqa: E402

from app.auth.deps import current_user  # noqa: E402
from app.auth.models import User  # noqa: E402
from app.lyrics.routes import service as lyrics_service  # noqa: E402
from app.main import app  # noqa: E402
from app.spotify import adapter  # noqa: E402
from app.spotify.ports import TokenBundle  # noqa: E402
from app.spotify.routes import accounts, pollers  # noqa: E402

adapter.CURRENTLY_PLAYING_URL = f"{base}/spotify/v1/me/player/currently-playing"
adapter.QUEUE_URL = f"{base}/spotify/v1/me/player/queue"
adapter.TOKEN_URL = f"{base}/spotify/token"
if args.no_prefetch:
    pollers._prefetch = None

TITLES = ["灯塔", "海风", "晚星", "渡口", "长街", "雨巷", "山岚", "归帆", "月台", "旧信", "林间", "远灯", "潮汐", "北岸", "微光", "夜航"]
ARTIST = "纸船乐队"
DURATION_MS = 200_000
TRACKS = [{"id": f"bench{i:02d}", "song_id": 9000 + i, "title": t} for i, t in enumerate(TITLES)]
state = {"i": 0, "started": time.time()}
spotify_calls: Counter[str] = Counter()
provider_calls: Counter[str] = Counter()


def lyrics_of(i: int) -> str:
    t = TITLES[i]
    return "\n".join(f"[00:{s:02d}.00]{t} line {n} (track {i})" for n, s in enumerate((1, 8, 15, 22, 29, 36), 1))


def track_json(i: int) -> dict:
    t = TRACKS[i]
    return {
        "type": "track", "id": t["id"], "name": t["title"], "duration_ms": DURATION_MS,
        "artists": [{"name": ARTIST}], "album": {"images": []},
    }


@app.post("/api/__bench/link")
async def bench_link(user: User = Depends(current_user)):
    await run_in_threadpool(accounts.save_app, user.id, "0" * 32, "1" * 32)
    await run_in_threadpool(accounts.save_token, user.id, TokenBundle("bench-access", "bench-refresh", 10 * 365 * 86400))
    pollers.restart(user.id)
    return {"ok": True}


@app.post("/api/__bench/play")
async def bench_play(request: Request):
    state["i"] = int((await request.json())["i"])
    state["started"] = time.time()
    return {"ok": True, "track": TRACKS[state["i"]]}


@app.get("/api/__bench/stats")
def bench_stats():
    return {"spotify": dict(spotify_calls), "providers": dict(provider_calls), "lyrics_counters": dict(lyrics_service.counters),
            "poller_counters": dict(pollers.counters), "prefetch": not args.no_prefetch}


@app.get("/api/__bench/spotify/v1/me/player/currently-playing")
def fake_currently_playing():
    spotify_calls["currently-playing"] += 1
    i = state["i"]
    return {"is_playing": True, "progress_ms": int((time.time() - state["started"]) * 1000) % DURATION_MS, "item": track_json(i)}


@app.get("/api/__bench/spotify/v1/me/player/queue")
def fake_queue():
    spotify_calls["queue"] += 1
    i = state["i"]
    return {"currently_playing": track_json(i), "queue": [track_json(j) for j in range(i + 1, min(i + 21, len(TRACKS)))]}


@app.post("/api/__bench/spotify/token")
def fake_token():
    spotify_calls["token"] += 1
    return {"access_token": "bench-access", "refresh_token": "bench-refresh", "expires_in": 3600}


@app.get("/api/__bench/netease/search")
async def fake_netease_search(keywords: str = ""):
    provider_calls["netease:search"] += 1
    await asyncio.sleep(args.search_ms / 1000)
    hits = [t for t in TRACKS if t["title"] in keywords]
    return {"result": {"songs": [
        {"id": t["song_id"], "name": t["title"], "artists": [{"name": ARTIST}], "duration": DURATION_MS, "album": {"name": "Bench"}}
        for t in hits
    ]}}


@app.get("/api/__bench/netease/lyric")
async def fake_netease_lyric(id: int = 0):
    provider_calls["netease:lyric"] += 1
    await asyncio.sleep(args.lyric_ms / 1000)
    i = id - 9000
    if not 0 <= i < len(TRACKS):
        return JSONResponse({}, status_code=404)
    return {"lrc": {"lyric": lyrics_of(i)}}


@app.get("/api/__bench/lrclib/api/search")
async def fake_lrclib_search():
    provider_calls["lrclib:search"] += 1
    await asyncio.sleep(args.lrclib_ms / 1000)
    return []


@app.get("/api/__bench/lrclib/api/get/{song_id}")
async def fake_lrclib_get(song_id: str):
    return Response(status_code=404)


if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=args.port, log_level="warning")
