import hashlib
import io
from urllib.parse import urlsplit

import segno
from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute
from sse_starlette.sse import EventSourceResponse

from app.auth.deps import client_ip, current_user
from app.auth.models import User
from app.auth.service import COOKIE_NAME, resolve_session
from app.core.db import run_db
from app.core.config import settings
from app.feed.deps import bearer_token
from app.lyrics.schemas import LyricsResponse
from app.rooms.admission import InvalidGrant, RoomEnded, Throttled, UnknownCode
from app.rooms.lyrics import InvalidAnchor
from app.rooms.runtime import RoomFull
from app.rooms.schemas import (
    RoomCode, RoomFence, RoomHostStatus, RoomInvite, RoomJoin, RoomJoinRequest, RoomLeaseRequest,
    RoomPresentationUpdate, RoomStart, RoomTime, TabId,
)
from app.rooms.service import LyricsSuperseded, RoomService
from app.rooms.store import Owner, RoomAbsent, RoomConflict, SessionRevoked, now_ms

_CACHE = {"Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer"}
_ERRORS = {
    InvalidGrant: (401, "invalid room grant"),
    RoomEnded: (410, "room ended"),
    RoomConflict: (409, "room or lease conflict"),
    RoomAbsent: (404, "room not found"),
    RoomFull: (409, "room full"),
    SessionRevoked: (401, "not signed in"),
    InvalidAnchor: (422, "invalid room anchor"),
    UnknownCode: (404, "check room code"),
    LyricsSuperseded: (409, "lyrics revision superseded"),
}
_STREAM = {200: {"content": {"text/event-stream": {}}}}


class RoomRoute(APIRoute):
    def get_route_handler(self):
        handler = super().get_route_handler()

        async def protected(request: Request):
            try:
                response = await handler(request)
            except RequestValidationError:
                # Pydantic errors can echo the code or arbitrary strings sent as credentials.
                response = JSONResponse({"detail": "invalid room request"}, status_code=422)
            except Throttled as exc:
                response = JSONResponse({"detail": "too many room requests"}, status_code=429, headers={"Retry-After": str(exc.seconds)})
            except tuple(_ERRORS) as exc:
                status, detail = _ERRORS[type(exc)]
                headers = {"Retry-After": "5"} if isinstance(exc, RoomFull) else None
                response = JSONResponse({"detail": detail}, status_code=status, headers=headers)
            except HTTPException as exc:
                response = JSONResponse({"detail": exc.detail}, status_code=exc.status_code, headers=exc.headers)
            response.headers.update(_CACHE)
            return response

        return protected


router = APIRouter(prefix="/api/rooms", tags=["rooms"], route_class=RoomRoute)
rooms = RoomService()


def _owner(request: Request, user: User = Depends(current_user)) -> Owner:
    return Owner(user.id, hashlib.sha256(request.cookies[COOKIE_NAME].encode()).hexdigest())


def _same_origin(request: Request) -> None:
    public = urlsplit(settings.public_base_url)
    if request.headers.get("origin") != f"{public.scheme}://{public.netloc}":
        raise HTTPException(403, "invalid request origin")


def _token(request: Request) -> str:
    return bearer_token(request.headers.get("authorization"))


def _sse(events) -> EventSourceResponse:
    return EventSourceResponse(events, ping=10, send_timeout=5, headers=_CACHE)


@router.post("", response_model=RoomInvite, dependencies=[Depends(_same_origin)])
async def create_room(body: RoomStart, owner: Owner = Depends(_owner)):
    return await rooms.create(owner, body)


@router.get("/current", response_model=RoomHostStatus | None)
async def current_room(tab_id: TabId, owner: Owner = Depends(_owner)):
    return await rooms.current(owner, tab_id)


@router.post("/current/lease", response_model=RoomHostStatus, dependencies=[Depends(_same_origin)])
async def lease_room(body: RoomLeaseRequest, owner: Owner = Depends(_owner)):
    return await rooms.lease(owner, body)


@router.patch("/current/presentation", response_model=RoomHostStatus, dependencies=[Depends(_same_origin)])
async def present_room(body: RoomPresentationUpdate, owner: Owner = Depends(_owner)):
    return await rooms.present(owner, body)


@router.post("/current/rotate", response_model=RoomInvite, dependencies=[Depends(_same_origin)])
async def rotate_room(body: RoomFence, owner: Owner = Depends(_owner)):
    return await rooms.rotate(owner, body)


@router.post("/current/qr", responses={200: {"content": {"image/svg+xml": {}}}}, response_class=Response,
             dependencies=[Depends(_same_origin)])
async def room_qr(body: RoomCode, owner: Owner = Depends(_owner)):
    code = await rooms.qr_code(owner, body.code)
    svg = io.BytesIO()
    segno.make_qr(f"{settings.public_base_url.rstrip('/')}/r/{code}").save(svg, kind="svg")
    return Response(svg.getvalue(), media_type="image/svg+xml")


@router.delete("/current", status_code=204, dependencies=[Depends(_same_origin)])
async def end_room(body: RoomFence, owner: Owner = Depends(_owner)):
    await rooms.end(owner, body)
    return Response(status_code=204)


@router.post("/join", response_model=RoomJoin)
async def join_room(body: RoomJoinRequest, request: Request):
    if body.code is not None:
        return await rooms.admission.join(client_ip(request), body.code)
    return await rooms.admission.refresh(client_ip(request), _token(request))


@router.get("/time", response_model=RoomTime)
async def room_time(request: Request):
    # Guests send their grant; the host's tab is signed in (throttled before the lookup).
    if request.headers.get("authorization") is not None:
        await rooms.guest_room(_token(request))
    else:
        rooms.admission.host_time(client_ip(request))
        token = request.cookies.get(COOKIE_NAME, "")
        if await run_db(lambda db: resolve_session(db, token)) is None:
            raise HTTPException(401, "not signed in")
    return RoomTime(now_ms=now_ms())


@router.get("/lyrics", response_model=LyricsResponse)
async def room_lyrics(request: Request, revision: int = Query(ge=1)):
    return await rooms.guest_lyrics(_token(request), revision)


@router.get("/stream", response_class=EventSourceResponse, responses=_STREAM)
async def room_stream(request: Request):
    return _sse(await rooms.guest_stream(client_ip(request), _token(request)))
