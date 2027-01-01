from fastapi import APIRouter, Depends

from app.admin.schemas import StatsResponse
from app.admin.service import collect
from app.auth.deps import current_admin
from app.core.db import run_db
from app.feed.routes import feeds
from app.lyrics.routes import service as lyrics_service
from app.recognize.routes import service as recognize_service
from app.spotify.routes import pollers

router = APIRouter(prefix="/api/admin", tags=["admin"], dependencies=[Depends(current_admin)])


@router.get("/stats", response_model=StatsResponse)
async def stats():  # async: the registries belong to the event loop
    counters = dict(lyrics_service.counters) | dict(feeds.counters) | dict(recognize_service.counters) | dict(pollers.counters)  # all since process start
    running = pollers.snapshot() + feeds.snapshot()
    return await run_db(lambda db: collect(db, running, counters, lyrics_service.counting_since))
