from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from app.nowplaying.schemas import Source

TabId = Annotated[str, Field(pattern=r"^[A-Za-z0-9_-]{16,80}$")]
EpochMs = Annotated[int, Field(ge=0, le=9_007_199_254_740_991)]
Counter = Annotated[int, Field(ge=1, le=9_007_199_254_740_991)]
PositionMs = Annotated[int, Field(ge=0, le=86_400_000)]
RoomMode = Literal["waiting", "search", "listen", "live"]


class RoomTrack(BaseModel):
    id: str = Field(min_length=1, max_length=160)
    title: str = Field(min_length=1, max_length=500)
    artist: str = Field(max_length=500)
    duration_ms: PositionMs | None


class RoomAnchor(BaseModel):
    position_ms: PositionMs
    at_ms: EpochMs
    playing: bool
    valid_until_ms: EpochMs


class RoomLyricsIdentity(BaseModel):
    source: Literal["netease", "lrclib"]
    song_id: str = Field(pattern=r"^[0-9]{1,20}$")


class RoomLiveLyrics(BaseModel):
    track_id: str = Field(min_length=1, max_length=160)
    identity: RoomLyricsIdentity | None


class RoomWaiting(BaseModel):
    mode: Literal["waiting"]


class RoomLive(BaseModel):
    mode: Literal["live"]
    source: Source
    lyrics: RoomLiveLyrics | None = None


class RoomSearch(BaseModel):
    mode: Literal["search"]
    track: RoomTrack
    anchor: RoomAnchor
    lyrics: RoomLyricsIdentity | None


class RoomListen(RoomSearch):
    mode: Literal["listen"]


RoomPresentation = Annotated[RoomWaiting | RoomLive | RoomSearch | RoomListen, Field(discriminator="mode")]


class RoomStart(BaseModel):
    tab_id: TabId
    alias: str | None = Field(default=None, max_length=48)
    presentation: RoomPresentation


class RoomFence(BaseModel):
    tab_id: TabId
    generation: Counter
    sequence: Counter


class RoomPresentationUpdate(RoomFence):
    presentation: RoomPresentation


class RoomLeaseRequest(BaseModel):
    """`generation`: renew this tab's lease. Neither: take a lease nobody holds.
    `takeover`: the owner taps "Take over here" — take it even from another tab or
    device that still holds it (its next write is refused: the generation moves on)."""

    tab_id: TabId
    generation: Counter | None = None
    takeover: bool = False

    @model_validator(mode="after")
    def _one_intent(self):
        if self.takeover and self.generation is not None:
            raise ValueError("a takeover carries no generation")
        return self


class RoomLease(BaseModel):
    generation: int
    sequence: int
    expires_at_ms: int


class RoomHostStatus(BaseModel):
    id: str
    alias: str | None
    expires_at_ms: int
    viewer_count: int
    mode: RoomMode
    epoch: int
    code_version: int
    lease: RoomLease | None
    can_resume: bool
    needs_listen_anchor: bool


class RoomInvite(BaseModel):
    room: RoomHostStatus
    code: str


class RoomCode(BaseModel):
    code: str = Field(max_length=64)


class RoomJoinRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    code: str | None = Field(default=None, max_length=64)


class RoomJoin(BaseModel):
    state: Literal["active", "ended"]
    grant: str | None
    expires_at_ms: int | None


class RoomTime(BaseModel):
    now_ms: int


class RoomSnapshot(BaseModel):
    revision: int
    epoch: int
    mode: RoomMode
    anchor: RoomAnchor | None
    track: RoomTrack | None
    lyrics_revision: int | None
    viewer_count: int
    availability: Literal["ready", "waiting", "stale", "ended"]
    alias: str | None
    host_offset_ms: int
