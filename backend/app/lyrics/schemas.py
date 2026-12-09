from pydantic import BaseModel


class LyricLineSchema(BaseModel):
    t: int
    text: str


class LyricsResponse(BaseModel):
    lines: list[LyricLineSchema]
    translation_lines: list[LyricLineSchema]
    source: str  # "netease" | "lrclib" | "" when nothing matched
    song_id: str
    manual: bool  # someone picked this match by hand
    cantonese: bool  # sung in Cantonese (guessed, or marked by a reader)
    romanization_lines: list[LyricLineSchema]  # Jyutping per line, same t; [] unless cantonese
    # False: untimed lyrics (picked by hand, or a search/preview result). Each line's `t`
    # is then its index, not a time; translation_lines is []. Shown static, scrolled by hand.
    synced: bool


class CantoneseRequest(BaseModel):
    track_id: str
    title: str
    artist: str
    duration_ms: int | None = None
    cantonese: bool


class CandidateSchema(BaseModel):
    source: str
    song_id: str
    # The source of the lyrics the reader was shown, when they say those were the wrong
    # song. Omitted = they just prefer the picked source for this track (personal).
    wrong_source: str | None = None
    name: str
    artists: list[str]
    album: str | None
    duration_ms: int | None
    score: float
    selected: bool
    synced: bool  # False: known to have only untimed lyrics (can still be picked)


class SearchHit(BaseModel):
    source: str
    song_id: str
    name: str
    artists: list[str]
    album: str | None
    duration_ms: int | None
    synced: bool  # False: known to have only untimed lyrics


class SearchResponse(BaseModel):
    results: list[SearchHit]


class CandidatesResponse(BaseModel):
    candidates: list[CandidateSchema]


class ChoiceRequest(BaseModel):
    track_id: str
    title: str
    artist: str
    duration_ms: int | None = None
    source: str
    song_id: str
    # The source of the lyrics the reader was shown, when they say those were the wrong
    # song. Omitted = they just prefer the picked source for this track (personal).
    wrong_source: str | None = None
