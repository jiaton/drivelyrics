from fastapi import APIRouter, Depends, HTTPException, Query

from app.auth.deps import current_user
from app.auth.models import User
from app.core.config import settings
from app.core.db import run_db
from app.lyrics.adapter import LrclibClient, NeteaseLyricsClient
from app.core.rate_limit import MinInterval
from app.lyrics.cantonese import vote_cantonese
from app.lyrics.schemas import CandidateSchema, CandidatesResponse, CantoneseRequest, ChoiceRequest, LyricsResponse, SearchHit, SearchResponse
from app.lyrics.order import order_for, source_order
from app.lyrics.service import LyricsResult, LyricsService, NoLyrics, ProviderUnavailable, TrackInfo, UnknownSource
from app.preferences.service import get_preferences, set_track_offset, track_offset

router = APIRouter(prefix="/api/lyrics", tags=["lyrics"])
# Each search queries every provider; each song view may fetch from one.
_search_limit = MinInterval(1.0)
_song_limit = MinInterval(0.5)

service = LyricsService(([NeteaseLyricsClient()] if settings.netease_api_base_url else []) + [LrclibClient()])


def _track(track_id: str = Query(...), title: str = Query(...), artist: str = Query(...), duration_ms: int | None = Query(None)) -> TrackInfo:
    return TrackInfo(track_id, title, artist, duration_ms)


async def _order(user: User, track: TrackInfo) -> list[str]:
    return await run_db(lambda db: order_for(db, user.id, track))


async def _for_reader(result: LyricsResult, user: User, track: TrackInfo) -> LyricsResponse:
    return _response(result, await run_db(lambda db: track_offset(db, user.id, track.track_id)))


def _response(result: LyricsResult, track_offset_ms: int = 0) -> LyricsResponse:
    return LyricsResponse(
        lines=result.lines,
        translation_lines=result.translation_lines,
        source=result.source,
        song_id=result.song_id,
        manual=result.manual,
        cantonese=result.cantonese,
        romanization_lines=result.romanization_lines,
        synced=result.synced,
        track_offset_ms=track_offset_ms,
    )


@router.get("", response_model=LyricsResponse)
async def get_lyrics(track: TrackInfo = Depends(_track), user: User = Depends(current_user)):
    result = await service.get_lyrics(track, await _order(user, track), user.id)
    return await _for_reader(result, user, track)


@router.get("/candidates", response_model=CandidatesResponse)
async def get_candidates(track: TrackInfo = Depends(_track), user: User = Depends(current_user)):
    shown = await service.get_lyrics(track, await _order(user, track))  # cached: cheap
    selected = (shown.source, shown.song_id)
    return CandidatesResponse(
        candidates=[
            CandidateSchema(
                source=c.candidate.source,
                song_id=c.candidate.song_id,
                name=c.candidate.name,
                artists=c.candidate.artists,
                album=c.candidate.album,
                duration_ms=c.candidate.duration_ms,
                score=round(c.score, 2),
                selected=(c.candidate.source, c.candidate.song_id) == selected,
                synced=c.candidate.synced is not False,
            )
            for c in await service.candidates(track)
        ]
    )


@router.post("/choice", response_model=LyricsResponse)
async def choose(body: ChoiceRequest, user: User = Depends(current_user)):
    track = TrackInfo(body.track_id, body.title, body.artist, body.duration_ms)
    try:
        result = await service.choose(track, body.source, body.song_id, user.id, body.wrong_source)
    except UnknownSource:
        raise HTTPException(status_code=400, detail="unknown lyrics source")
    except NoLyrics:
        raise HTTPException(status_code=422, detail="that song has no lyrics")
    # Other lyrics, other timing (owner 2026-12-13): the reader's own per-song offset was
    # set against the lyrics they had; any pick drops it (theirs only).
    await run_db(lambda db: set_track_offset(db, user.id, track.track_id, 0))
    return _response(result, 0)


@router.put("/cantonese", response_model=LyricsResponse)
async def set_cantonese(body: CantoneseRequest, user: User = Depends(current_user)):
    """The reader's vote on whether the track is Cantonese (decides it for them, counts
    once for everyone else); answers with its lyrics as they now see them."""
    track = TrackInfo(body.track_id, body.title, body.artist, body.duration_ms)
    await run_db(lambda db: vote_cantonese(db, track.track_id, body.cantonese, user.id))
    result = await service.get_lyrics(track, await _order(user, track), user.id)
    return await _for_reader(result, user, track)


@router.get("/search", response_model=SearchResponse)
async def search(q: str = Query(min_length=1, max_length=100), user: User = Depends(current_user)):
    """The search screen: songs matching free text, from every source."""
    if not _search_limit.allow(user.id):
        raise HTTPException(status_code=429, detail="searching too fast")
    query = q.strip()
    prefs = await run_db(lambda db: get_preferences(db, user.id))
    order = source_order(TrackInfo("", query, "", None), prefs.lyrics_source, prefs.show_translation)
    hits = await service.search(query, order)
    return SearchResponse(
        results=[SearchHit(source=h.source, song_id=h.song_id, name=h.name, artists=h.artists, album=h.album, duration_ms=h.duration_ms, synced=h.synced is not False) for h in hits]
    )


@router.get("/song", response_model=LyricsResponse)
async def song(
    source: str = Query(...),
    song_id: str = Query(pattern=r"^\d{1,20}$"),
    user: User = Depends(current_user),
):
    """One search result's lyrics."""
    if not _song_limit.allow(user.id):
        raise HTTPException(status_code=429, detail="too fast")
    try:
        return _response(await service.song(source, song_id))
    except UnknownSource:
        raise HTTPException(status_code=400, detail="unknown lyrics source")
    except NoLyrics:
        raise HTTPException(status_code=422, detail="that song has no lyrics")
    except ProviderUnavailable:
        raise HTTPException(status_code=502, detail="lyrics provider unavailable")
