import logging

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import RedirectResponse
from sqlalchemy.exc import OperationalError
from starlette.concurrency import run_in_threadpool

from app.auth.deps import current_user, optional_user
from app.auth.models import User
from app.lyrics.prefetch import warm
from app.lyrics.routes import service as lyrics_service
from app.lyrics.service import TrackInfo
from app.spotify.adapter import SpotifyApiClient
from app.spotify.poller import PollerRegistry
from app.spotify.ports import QueuedTrack, SpotifyAuthError
from app.spotify.schemas import SpotifyAppRequest, SpotifyStatusResponse
from app.spotify.service import REDIRECT_URI, SpotifyAccounts, pending_states

log = logging.getLogger(__name__)

router = APIRouter(prefix="/api/spotify", tags=["spotify"])
client = SpotifyApiClient()
accounts = SpotifyAccounts()


async def _prefetch_lyrics(user_id: int, upcoming: list[QueuedTrack]) -> None:
    """The poller's look-ahead → the lyrics cache (the two domains meet only here)."""
    await warm(lyrics_service, user_id, [TrackInfo(t.track_id, t.name, t.artist, t.duration_ms) for t in upcoming])


pollers = PollerRegistry(client, accounts, prefetch=_prefetch_lyrics)


def _status(user_id: int) -> SpotifyStatusResponse:
    s = accounts.status(user_id)
    return SpotifyStatusResponse(app_configured=s.app_configured, client_id=s.client_id, connected=s.connected, redirect_uri=REDIRECT_URI)


@router.get("/status", response_model=SpotifyStatusResponse)
def status(user: User = Depends(current_user)):
    return _status(user.id)


@router.put("/app", response_model=SpotifyStatusResponse)
async def save_app(body: SpotifyAppRequest, user: User = Depends(current_user)):
    await run_in_threadpool(accounts.save_app, user.id, body.client_id, body.client_secret)
    pollers.restart(user.id)  # async: it cancels a task and wakes open streams
    return await run_in_threadpool(_status, user.id)


@router.delete("/app", response_model=SpotifyStatusResponse)
async def remove_app(user: User = Depends(current_user)):
    await run_in_threadpool(accounts.remove_app, user.id)
    pollers.restart(user.id)
    return await run_in_threadpool(_status, user.id)


@router.get("/connect")
def connect(user: User = Depends(current_user)):
    creds = accounts.credentials(user.id)
    if creds is None:
        raise HTTPException(status_code=409, detail="add your Spotify app first")
    return RedirectResponse(client.build_authorize_url(creds, pending_states.issue(user.id), REDIRECT_URI))


@router.get("/callback")
async def callback(
    code: str | None = None,
    state: str | None = None,
    error: str | None = None,
    user: User | None = Depends(optional_user),
):
    state_user = pending_states.consume(state) if state else None
    # The state names who started the link; the browser finishing it must be them.
    if error or not code or state_user is None or user is None or user.id != state_user:
        return RedirectResponse("/?spotify=failed")
    creds = await run_in_threadpool(accounts.credentials, user.id)
    if creds is None:
        return RedirectResponse("/?spotify=failed")
    try:
        bundle = await client.exchange_code(creds, code, REDIRECT_URI)
    except SpotifyAuthError:
        return RedirectResponse("/?spotify=bad-credentials")
    try:
        await run_in_threadpool(accounts.save_token, user.id, bundle)
    except OperationalError:  # the database stayed locked; the code is used up, so start over
        log.exception("the Spotify link of user %s could not be saved", user.id)
        return RedirectResponse("/?spotify=failed")
    pollers.restart(user.id)
    return RedirectResponse("/?spotify=connected")
