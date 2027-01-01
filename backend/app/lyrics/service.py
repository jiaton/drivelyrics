import asyncio
import logging
from collections import Counter
import time
import weakref
from dataclasses import dataclass, field

from sqlalchemy.exc import OperationalError
from sqlmodel import Session, delete, select, update

from app.core.db import begin_write, run_db
from app.lyrics.cantonese import is_cantonese
from app.lyrics.jyutping import line_jyutping
from app.lyrics.lrc_parser import is_synced, parse_lyrics
from app.lyrics.matching import Candidate, ScoredCandidate, is_acceptable, is_confident, query_title, rank, split_artists
from app.lyrics.models import CantoneseVote, LyricsText, TrackMatch, UserTrackSource
from app.lyrics.ports import LyricsSourcePort

# Bump when matching changes in a way that should re-match already-cached tracks. Rows
# written by an older matcher are treated as misses (and overwritten), so a fix reaches
# tracks that were matched wrong before it. Manual picks are never re-matched.
# 1 = artist filter + closest duration (title ignored); 2 = matching.py scoring;
# 3 = keyed by Spotify track id, NetEase + LRCLIB.
MATCH_VERSION = 3

MAX_CANDIDATES = 12
SEARCH_HITS_PER_SOURCE = 10

log = logging.getLogger(__name__)


class UnknownSource(Exception):
    pass


class NoLyrics(Exception):
    """The song has no lyrics at all, timed or not."""


class ProviderUnavailable(Exception):
    pass


@dataclass
class TrackInfo:
    track_id: str
    title: str
    artist: str
    duration_ms: int | None


@dataclass
class LyricsResult:
    lines: list[dict]
    translation_lines: list[dict]
    source: str  # "" = no lyrics found
    song_id: str
    manual: bool
    cantonese: bool = False
    romanization_lines: list[dict] = field(default_factory=list)  # Jyutping, Cantonese songs only
    synced: bool = True  # False: plain text, `t` is each line's index (lrc_parser.parse_plain)


class LyricsService:
    """Shared by every user: lyrics for a Spotify track are the same whoever plays it,
    so one lookup (or one person's manual fix) serves everyone.

    Each DB step is its own short session in a worker thread (core/db.run_db): no
    connection, read snapshot or write lock is ever held while a provider answers."""

    def __init__(self, sources: list[LyricsSourcePort]) -> None:
        self._sources = {s.name: s for s in sources}
        # One lookup per track at a time: two screens opening the same new song wait
        # for the first lookup instead of each searching the providers.
        self._locks: weakref.WeakValueDictionary[str, asyncio.Lock] = weakref.WeakValueDictionary()
        # Since process start (in memory, reset by a restart): what lookups cost and
        # what readers ended up seeing. Read by the admin stats page.
        self.counters: Counter[str] = Counter()
        self.counting_since = time.time()

    @property
    def source_names(self) -> list[str]:
        return list(self._sources)

    def _ordered(self, order: list[str]) -> list[LyricsSourcePort]:
        return [self._sources[n] for n in order if n in self._sources]

    async def _search(self, source: LyricsSourcePort, track: TrackInfo, broad: bool, synced_only: bool) -> list[ScoredCandidate]:
        """"title artist" first; then, if broad or nothing convincing came back, the bare
        title as well (a differently written artist in the query can push the real song
        out of the provider's top hits: 兄弟 + "Mayday" returned only other artists').
        synced_only: leave out hits known to have only plain lyrics (automatic matching)."""

        async def hits_for(query: str) -> list[Candidate]:
            found = await source.search(query)
            return [c for c in found if c.synced is not False] if synced_only else found

        hits = await hits_for(f"{track.title} {' '.join(split_artists(track.artist))}")
        ranked = rank(track.title, track.artist, track.duration_ms, hits)
        if broad or not ranked or not is_confident(ranked[0]):
            hits += await hits_for(query_title(track.title))
            ranked = rank(track.title, track.artist, track.duration_ms, hits)
        return ranked

    async def match_in(self, source: LyricsSourcePort, track: TrackInfo) -> ScoredCandidate | None:
        ranked = await self._search(source, track, broad=False, synced_only=True)
        return ranked[0] if ranked and is_acceptable(ranked[0]) else None

    async def candidates(self, track: TrackInfo) -> list[ScoredCandidate]:
        """Everything plausible from every source, best first, for the manual picker —
        plain (untimed) lyrics included: they can be picked too. Whether a hit is timed
        is filled in from the cache where the provider's search doesn't say."""
        results = await asyncio.gather(
            *(self._search(s, track, broad=True, synced_only=False) for s in self._sources.values()), return_exceptions=True
        )
        merged = [c for r in results if isinstance(r, list) for c in r]
        merged.sort(key=lambda c: (c.score, c.candidate.synced is not False), reverse=True)
        merged = merged[:MAX_CANDIDATES]
        await run_db(lambda db: _known_timing(db, [c.candidate for c in merged]))
        return merged

    async def _text(self, source: str, song_id: str) -> LyricsText:
        row = await run_db(lambda db: db.get(LyricsText, (source, song_id)))
        if row is not None:
            return row
        raw = await self._sources[source].fetch_raw_lyric(song_id)
        lrc = raw.lrc or ""

        def fetched() -> LyricsText:
            return LyricsText(
                source=source,
                song_id=song_id,
                lrc_text=lrc,
                synced=is_synced(lrc),
                tlyric_text=raw.tlyric or "",
                romanized=raw.romanized,
                fetched_at=time.time(),
            )

        def save(db: Session) -> LyricsText:
            begin_write(db)
            row = db.get(LyricsText, (source, song_id))
            if row is None:  # not fetched by another lookup meanwhile
                row = fetched()
                db.add(row)
            db.commit()
            return row

        try:
            return await run_db(save)
        except OperationalError:  # the write lock didn't come free: a cache miss next time, not an error now
            log.warning("could not cache the lyrics %s:%s", source, song_id)
            return fetched()

    def _result(self, row: TrackMatch | None, text: LyricsText | None, cantonese: bool = False) -> LyricsResult:
        synced = text.synced if text else True
        lines = parse_lyrics(text.lrc_text, synced) if text else []
        return LyricsResult(
            lines=lines,
            # Matched to lines by time, which plain lyrics don't have.
            translation_lines=parse_lyrics(text.tlyric_text, True) if text and synced else [],
            synced=synced,
            source=row.source if row and text else "",
            song_id=row.source_song_id if row and text else "",
            manual=bool(row and text and row.manual),
            cantonese=cantonese,
            romanization_lines=[{"t": line["t"], "text": jp} for line in lines if (jp := line_jyutping(line["text"]))] if cantonese else [],
        )

    async def _finish(self, track_id: str, row: TrackMatch | None, text: LyricsText, user_id: int | None = None) -> LyricsResult:
        return self._result(row, text, cantonese=await is_cantonese(self._sources, track_id, text, user_id))

    def _put(self, db: Session, track: TrackInfo, source: str, song_id: str, manual: bool, user_id: int | None) -> TrackMatch:
        """Sets the track's row for `source`; the caller commits."""
        row = db.get(TrackMatch, (track.track_id, source)) or TrackMatch(
            spotify_track_id=track.track_id, source=source, title="", artist="", match_version=0, updated_at=0
        )
        row.title, row.artist, row.source_song_id = track.title, track.artist, song_id
        row.match_version, row.manual, row.chosen_by = MATCH_VERSION, manual, user_id
        row.updated_at = time.time()
        db.add(row)
        return row

    async def _save_match(self, track: TrackInfo, source: str, song_id: str) -> TrackMatch:
        def save(db: Session) -> TrackMatch:
            begin_write(db)
            row = db.get(TrackMatch, (track.track_id, source))
            if row is None or not row.manual:  # else someone corrected it while we searched
                row = self._put(db, track, source, song_id, manual=False, user_id=None)
            db.commit()
            return row

        try:
            return await run_db(save)
        except OperationalError:  # shown all the same; the next play searches again
            log.warning("could not cache the match of %s in %s", track.track_id, source)
            return TrackMatch(
                spotify_track_id=track.track_id, source=source, title=track.title, artist=track.artist,
                source_song_id=song_id, match_version=MATCH_VERSION, updated_at=time.time(),
            )

    async def _lyrics_of(self, row: TrackMatch, cached: LyricsText | None) -> LyricsText | None:
        """The row's lyrics if it points at a song with synced lines — or, for a manual
        row (someone picked it by hand), with any lines at all."""
        if not row.source_song_id or row.source not in self._sources:
            return None
        text = cached or await self._text(row.source, row.source_song_id)
        if not row.manual and not text.synced:
            return None
        return text if parse_lyrics(text.lrc_text, text.synced) else None

    async def get_lyrics(
        self, track: TrackInfo, order: list[str], user_id: int | None = None, *, prefetch: bool = False
    ) -> LyricsResult:
        """The first source in the reader's order whose row has synced lyrics (plain ones
        only when picked by hand: automatic matches fall through to the next source). Within a
        source, a manual row (someone's correction) simply *is* that source's answer; a
        manual row with no song ("this source has the wrong song") is skipped and never
        re-searched. A source is only searched when a reader reaches it, and the result
        is cached for everyone. A provider error isn't cached: the next play retries.
        prefetch: warming the cache ahead of play (lyrics/prefetch.py), counted apart."""
        lock = self._locks.get(track.track_id)
        if lock is None:
            lock = self._locks[track.track_id] = asyncio.Lock()
        async with lock:
            rows, texts = await run_db(lambda db: _cached(db, track.track_id))
            searched = False
            for source in self._ordered(order):
                row = rows.get(source.name)
                if row is None or (not row.manual and row.match_version < MATCH_VERSION):
                    searched = True
                    try:
                        best = await self.match_in(source, track)
                        song_id = best.candidate.song_id if best else ""
                        if song_id:
                            await self._text(source.name, song_id)  # fetch now: errors land here
                    except Exception:
                        log.exception("lyrics lookup via %s failed", source.name)
                        self.counters[f"error:{source.name}"] += 1
                        continue
                    row = await self._save_match(track, source.name, song_id)
                if text := await self._lyrics_of(row, texts.get((row.source, row.source_song_id))):
                    self._count(searched, row.source, prefetch)
                    return await self._finish(track.track_id, row, text, user_id)
            self._count(searched, "", prefetch)
            return self._result(None, None)

    def _count(self, searched: bool, shown_source: str, prefetch: bool = False) -> None:
        if prefetch:
            self.counters["prefetch:searched" if searched else "prefetch:cached"] += 1
            return
        self.counters["searched" if searched else "cached"] += 1
        self.counters[f"shown:{shown_source or 'none'}"] += 1

    async def choose(
        self, track: TrackInfo, source: str, song_id: str, user_id: int, wrong_source: str | None = None
    ) -> LyricsResult:
        """A reader picked (source, song_id) as this track's lyrics.
        - For everyone: it becomes `source`'s answer for this track (a correction within
          that source; readers preferring the other source are unaffected).
        - For this reader only: `source` is pinned for this track, so they see it even if
          they'd normally get the other source first.
        - wrong_source: the reader said the lyrics they were shown (from that other
          source) were the wrong song. That source is then skipped for this track, for
          everyone — without this, switching source is just a personal preference.
        Validated by fetching the lyrics, so a pick can't point at nothing. Plain
        (untimed) lyrics can be picked: when a source has only those, they beat none."""
        if source not in self._sources or (wrong_source is not None and wrong_source not in self._sources):
            raise UnknownSource(source)
        text = await self._text(source, song_id)
        if not parse_lyrics(text.lrc_text, text.synced):
            raise NoLyrics(f"{source}:{song_id}")
        row = await run_db(lambda db: self._pick(db, track, source, song_id, text.synced, user_id, wrong_source))
        self.counters["picks"] += 1
        return await self._finish(track.track_id, row, text, user_id)

    def _pick(
        self, db: Session, track: TrackInfo, source: str, song_id: str, synced: bool, user_id: int, wrong_source: str | None
    ) -> TrackMatch:
        begin_write(db)
        row = db.get(TrackMatch, (track.track_id, source))
        if row is None or row.manual or row.source_song_id != song_id or not synced:
            # A different answer than this source's automatic match: a correction.
            # (Re-picking the automatic match itself, e.g. to switch source, changes
            # nothing for anyone else and isn't one — unless its lyrics are untimed:
            # automatic matching never shows those, so picking them is what makes them shown.)
            row = self._put(db, track, source, song_id, manual=True, user_id=user_id)
        if wrong_source and wrong_source != source:
            self._put(db, track, wrong_source, "", manual=True, user_id=user_id)
        pin = db.get(UserTrackSource, (user_id, track.track_id)) or UserTrackSource(
            user_id=user_id, spotify_track_id=track.track_id, source=source, updated_at=0
        )
        pin.source, pin.updated_at = source, time.time()
        db.add(pin)
        db.commit()
        return row

    async def search(self, query: str, order: list[str]) -> list[Candidate]:
        """Free-text search (the search screen, no Spotify track involved): each source's
        own hits in its own order, sources in `order`. A failing source is left out."""
        sources = self._ordered(order)
        results = await asyncio.gather(*(s.search(query) for s in sources), return_exceptions=True)
        self.counters["searches"] += 1
        hits: list[Candidate] = []
        for source, result in zip(sources, results):
            if isinstance(result, BaseException):
                log.warning("search via %s failed: %r", source.name, result)
                self.counters[f"error:{source.name}"] += 1
                continue
            hits += result[:SEARCH_HITS_PER_SOURCE]
        await run_db(lambda db: _known_timing(db, hits))
        return hits

    async def song(self, source: str, song_id: str, *, track_id: str = "", user_id: int | None = None) -> LyricsResult:
        """One provider song's lyrics, for the search screen and the picker's preview,
        plain ones included. Cached like any other lyrics text; touches no track's match."""
        if source not in self._sources:
            raise UnknownSource(source)
        try:
            text = await self._text(source, song_id)
        except Exception as exc:
            self.counters[f"error:{source}"] += 1
            raise ProviderUnavailable(source) from exc
        if not parse_lyrics(text.lrc_text, text.synced):
            raise NoLyrics(f"{source}:{song_id}")
        result = await self._finish(track_id, None, text, user_id)
        result.source, result.song_id = source, song_id
        return result


def _cached(db: Session, track_id: str) -> tuple[dict[str, TrackMatch], dict[tuple[str, str], LyricsText]]:
    """What is stored for a track: each source's match, and those matches' lyrics."""
    rows = {row.source: row for row in db.exec(select(TrackMatch).where(TrackMatch.spotify_track_id == track_id))}
    found = [db.get(LyricsText, (row.source, row.source_song_id)) for row in rows.values() if row.source_song_id]
    return rows, {(text.source, text.song_id): text for text in found if text is not None}


def _known_timing(db: Session, hits: list[Candidate]) -> None:
    """Fill in whether a hit is timed from the cache, where the provider's search
    didn't say (NetEase): lyrics someone already opened."""
    for hit in hits:
        if hit.synced is None and (text := db.get(LyricsText, (hit.source, hit.song_id))) is not None and text.lrc_text:
            hit.synced = text.synced


def forget_user(db: Session, user_id: int) -> None:
    """Part of account deletion, which commits: drop the user's own source pins and votes;
    keep their corrections (they help everyone) but no longer say who made them."""
    db.exec(delete(UserTrackSource).where(UserTrackSource.user_id == user_id))
    db.exec(update(TrackMatch).where(TrackMatch.chosen_by == user_id).values(chosen_by=None))
    db.exec(delete(CantoneseVote).where(CantoneseVote.user_id == user_id))
