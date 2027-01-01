"""Warming the shared lyrics cache for a track before anyone opens it: the lookup the
reader's own screen would make (their source order, pins and all), so the TrackMatch
and LyricsText rows it will hit exist when the track starts. Called for the track
coming up next in a watched Spotify session (spotify/poller.py)."""

import logging

from app.core.db import run_db
from app.lyrics.order import order_for
from app.lyrics.service import LyricsService, TrackInfo

log = logging.getLogger(__name__)


async def warm(service: LyricsService, user_id: int, tracks: list[TrackInfo]) -> None:
    for track in tracks:
        order = await run_db(lambda db: order_for(db, user_id, track))
        # Per-track lock inside: if the screen asks for it meanwhile, it waits for
        # this lookup instead of starting its own. Already-cached tracks cost no
        # provider request.
        await service.get_lyrics(track, order, user_id, prefetch=True)
