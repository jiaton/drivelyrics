"""Read lyrics as the authenticated owner. Guests request only an existing revision."""

from app.core.db import run_db
from app.lyrics.order import order_for
from app.lyrics.routes import _response, service
from app.lyrics.schemas import LyricsResponse
from app.lyrics.service import NoLyrics, ProviderUnavailable, TrackInfo, UnknownSource
from app.rooms.schemas import RoomLyricsIdentity, RoomSearch, RoomTrack
from app.rooms.store import now_ms


class InvalidAnchor(Exception):
    pass


async def exact(owner_id: int, track: RoomTrack, identity: RoomLyricsIdentity | None, *, search: bool = False) -> LyricsResponse | None:
    if identity is None:
        return None
    try:
        return _response(await service.song(
            identity.source, identity.song_id,
            track_id="" if search else track.id, user_id=None if search else owner_id,
        ))
    except NoLyrics:
        return None


async def automatic(owner_id: int, track: RoomTrack) -> LyricsResponse | None:
    info = TrackInfo(track.id, track.title, track.artist, track.duration_ms)
    order = await run_db(lambda db: order_for(db, owner_id, info))
    result = await service.get_lyrics(info, order, owner_id)
    return _response(result) if result.lines else None


async def prepare(owner_id: int, value: RoomSearch) -> tuple[RoomSearch, LyricsResponse | None]:
    now = now_ms()
    anchor = value.anchor
    if anchor.at_ms > now + 10_000 or anchor.valid_until_ms < anchor.at_ms:
        raise InvalidAnchor
    try:
        lyrics = await exact(owner_id, value.track, value.lyrics, search=value.mode == "search")
    except (UnknownSource, ProviderUnavailable) as exc:
        raise InvalidAnchor from exc

    end = value.track.duration_ms if value.mode == "listen" else None
    if end is None and lyrics and lyrics.synced and lyrics.lines:
        end = lyrics.lines[-1].t + (30_000 if value.mode == "search" else 20_000)
    if anchor.playing and end is not None:
        cutoff = anchor.at_ms + max(0, end - anchor.position_ms)
    else:
        cutoff = anchor.at_ms + 90_000
    if value.mode == "search" and (lyrics is None or not lyrics.synced):
        raise InvalidAnchor
    return value.model_copy(update={
        "anchor": anchor.model_copy(update={"valid_until_ms": min(anchor.valid_until_ms, cutoff)})
    }), lyrics
