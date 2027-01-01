import asyncio
import contextlib
import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from starlette.concurrency import run_in_threadpool

from app.account.routes import router as account_router
from app.admin.routes import router as admin_router
from app.auth.deps import SessionCookieMiddleware
from app.auth.device_routes import router as device_router
from app.auth.routes import router as auth_router
from app.auth.service import prune_dead_sessions
from app.core.db import init_db, run_db
from app.core.openapi import with_stream_schemas
from app.feed.routes import feeds
from app.feed.routes import router as feed_router
from app.feed.schemas import FeedEvent, FetchEvent, PingEvent, StopEvent
from app.feed.service import AccountGone
from app.lyrics.routes import router as lyrics_router
from app.nowplaying.routes import router as nowplaying_router
from app.rooms.routes import rooms, router as rooms_router
from app.rooms.schemas import RoomSnapshot
from app.recognize.routes import router as recognize_router
from app.preferences.routes import router as preferences_router
from app.spotify.routes import pollers
from app.spotify.routes import router as spotify_router
from app.spotify.schemas import NowPlayingResponse

logging.basicConfig(level=logging.INFO)


@asynccontextmanager
async def lifespan(app: FastAPI):
    await run_in_threadpool(init_db)
    await run_db(prune_dead_sessions)
    maintenance = asyncio.create_task(rooms.runtime.maintain())
    try:
        yield
    finally:
        maintenance.cancel()
        with contextlib.suppress(asyncio.CancelledError):
            await maintenance
        await rooms.runtime.stop()
        await pollers.stop_all()
        await feeds.stop_all()


# The document is public, next to docs/feed.md (the integration guide). No Swagger UI or
# ReDoc: they load third-party scripts from a CDN.
app = FastAPI(title="lyric", lifespan=lifespan, openapi_url="/api/openapi.json", docs_url=None, redoc_url=None)
app.add_middleware(SessionCookieMiddleware)
app.include_router(auth_router)
app.include_router(device_router)
app.include_router(spotify_router)
app.include_router(lyrics_router)
app.include_router(preferences_router)
app.include_router(admin_router)
app.include_router(account_router)
app.include_router(feed_router)
app.include_router(nowplaying_router)
app.include_router(recognize_router)
app.include_router(rooms_router)
app.openapi = with_stream_schemas(app, [NowPlayingResponse, FeedEvent, FetchEvent, StopEvent, PingEvent, RoomSnapshot])  # type: ignore[method-assign]


@app.exception_handler(AccountGone)
async def account_gone(request: Request, exc: AccountGone):
    return JSONResponse({"detail": "not signed in"}, status_code=401)


@app.get("/health")
def health():
    return {"status": "ok"}
