import logging
import re
from collections.abc import Callable
from urllib.parse import quote, urlsplit

import httpx
from fastapi import APIRouter, Depends, HTTPException, Query, Request
from fastapi.responses import JSONResponse, RedirectResponse
from sqlalchemy.exc import OperationalError
from sqlmodel import Session

from app.auth.adapter import GitHubOAuthClient, GoogleOAuthClient, ResendMailer
from app.auth.deps import client_ip, optional_user, session_cookie_header, signed_in
from app.auth.models import User
from app.auth.schemas import (
    DevLoginRequest,
    EmailStartRequest,
    EmailStartResponse,
    EmailVerifyRequest,
    MeResponse,
    OkResponse,
    UserSchema,
)
from app.auth.email_codes import EMAIL_CODE_TTL_SECONDS, EMAIL_RESEND_AFTER, TooSoon, email_codes
from app.auth.service import (
    COOKIE_NAME,
    AccountConflict,
    SessionError,
    create_session,
    delete_session,
    user_for_dev_login,
    user_for_email,
    user_for_github,
    user_for_google,
)
from app.core.config import settings
from app.core.db import get_session, run_db
from app.core.one_time_states import OneTimeStates

log = logging.getLogger(__name__)

router = APIRouter(prefix="/api/auth", tags=["auth"])
google = GoogleOAuthClient()
github = GitHubOAuthClient()
mailer = ResendMailer()
# OAuth state for Google and GitHub; payload: where to go after sign-in.
oauth_states: OneTimeStates[str] = OneTimeStates()
# Session handoff from an old hostname (payload: user id). Short-lived: it is used by an
# immediate redirect, never shown to a person.
handoffs: OneTimeStates[int] = OneTimeStates(ttl_seconds=120)

GOOGLE_REDIRECT_URI = f"{settings.public_base_url}/api/auth/google/callback"
GITHUB_REDIRECT_URI = f"{settings.public_base_url}/api/auth/github/callback"
_EMAIL = re.compile(r"[^@\s]+@[^@\s]+\.[^@\s]+")


def _safe_next(next_path: str | None) -> str:
    # Same-origin paths only: "/pair?code=X" yes, "//evil.com" or "https://…" no.
    if next_path and next_path.startswith("/") and not next_path.startswith("//") and "\\" not in next_path:
        return next_path
    return "/"


def _signin_failed(err: SessionError) -> RedirectResponse:
    return RedirectResponse("/?signin=conflict" if isinstance(err, AccountConflict) else "/?signin=failed")


async def _provider_sign_in(find_user: Callable[[Session], User], via: str, request: Request, next_path: str) -> RedirectResponse:
    """After Google or GitHub said who this is: their account (made or linked if need be)
    and a session for this browser."""
    user_agent = request.headers.get("user-agent", "")
    try:
        token = await run_db(lambda db: create_session(db, find_user(db).id, via, user_agent))
    except SessionError as err:
        return _signin_failed(err)
    except OperationalError:  # the database stayed locked; the provider's code is used up
        log.exception("sign-in via %s could not be saved", via)
        return RedirectResponse("/?signin=failed")
    return signed_in(RedirectResponse(next_path, status_code=303), token)


@router.get("/me", response_model=MeResponse)
def me(user: User | None = Depends(optional_user)):
    return MeResponse(
        user=UserSchema.model_validate(user, from_attributes=True) if user else None,
        google_enabled=bool(settings.google_client_id),
        github_enabled=bool(settings.github_client_id),
        email_enabled=mailer.enabled,
        dev_login=settings.dev_login,
        lyrics_sources=(["netease"] if settings.netease_api_base_url else []) + ["lrclib"],
    )


@router.get("/google/start")
def google_start(next: str | None = Query(None)):
    if not settings.google_client_id:
        raise HTTPException(status_code=503, detail="Google sign-in is not configured")
    state = oauth_states.issue(_safe_next(next))
    return RedirectResponse(google.build_authorize_url(state, GOOGLE_REDIRECT_URI))


@router.get("/google/callback")
async def google_callback(
    request: Request,
    code: str | None = None,
    state: str | None = None,
    error: str | None = None,
):
    next_path = oauth_states.consume(state) if state else None
    if error or not code or next_path is None:
        return RedirectResponse("/?signin=failed")
    try:
        identity = await google.identify(code, GOOGLE_REDIRECT_URI)
    except SessionError as err:
        return _signin_failed(err)
    return await _provider_sign_in(lambda db: user_for_google(db, identity), "google", request, next_path)


@router.get("/github/start")
def github_start(next: str | None = Query(None)):
    if not settings.github_client_id:
        raise HTTPException(status_code=503, detail="GitHub sign-in is not configured")
    state = oauth_states.issue(_safe_next(next))
    return RedirectResponse(github.build_authorize_url(state, GITHUB_REDIRECT_URI))


@router.get("/github/callback")
async def github_callback(
    request: Request,
    code: str | None = None,
    state: str | None = None,
    error: str | None = None,
):
    next_path = oauth_states.consume(state) if state else None
    if error or not code or next_path is None:
        return RedirectResponse("/?signin=failed")
    try:
        identity = await github.identify(code, GITHUB_REDIRECT_URI)
    except SessionError as err:
        return _signin_failed(err)
    except httpx.HTTPError:
        return RedirectResponse("/?signin=failed")
    return await _provider_sign_in(lambda db: user_for_github(db, identity), "github", request, next_path)


_MAIL = {
    "en": (
        "DriveLyrics sign-in code: {code}",
        "Your DriveLyrics sign-in code is {code}\n\nIt works for 10 minutes. "
        "If you didn't ask for it, ignore this email: nobody can sign in without the code.\n\n"
        "DriveLyrics · https://drivelyrics.com",
    ),
    "zh": (
        "DriveLyrics 登录验证码：{code}",
        "你的 DriveLyrics 登录验证码是 {code}\n\n验证码 10 分钟内有效。"
        "如非本人操作，请忽略此邮件。没有验证码，任何人都无法登录。\n\n"
        "DriveLyrics · https://drivelyrics.com",
    ),
}


def _clean_email(raw: str) -> str:
    email = raw.strip().lower()
    if len(email) > 254 or not _EMAIL.fullmatch(email):
        raise HTTPException(status_code=422, detail="not an email address")
    return email


@router.post("/email/start", response_model=EmailStartResponse)
async def email_start(body: EmailStartRequest, request: Request):
    """Mails a sign-in code. Answers the same whether or not the address has an
    account: the form must not tell anyone who uses DriveLyrics."""
    if not mailer.enabled:
        raise HTTPException(status_code=503, detail="email sign-in is not configured")
    email = _clean_email(body.email)
    ip = client_ip(request)
    try:
        code = email_codes.issue(email, ip)
    except TooSoon:
        raise HTTPException(status_code=429, detail="too many codes, try again later")
    subject, text = _MAIL.get(body.lang, _MAIL["en"])
    if not await mailer.send(email, subject.format(code=code), text.format(code=code)):
        email_codes.withdraw(email)
        raise HTTPException(status_code=502, detail="the email could not be sent")
    return EmailStartResponse(expires_in=EMAIL_CODE_TTL_SECONDS, resend_after=EMAIL_RESEND_AFTER)


@router.post("/email/verify", response_model=UserSchema)
def email_verify(body: EmailVerifyRequest, request: Request, db: Session = Depends(get_session)):
    # A wrong code is a 400, not a 401: five tries per code are the guard, and a typo
    # shouldn't feed fail2ban.
    email = _clean_email(body.email)
    if not email_codes.check(email, body.code):
        raise HTTPException(status_code=400, detail="wrong or expired code")
    user = user_for_email(db, email)
    token = create_session(db, user.id, "email", request.headers.get("user-agent", ""))
    return signed_in(JSONResponse(UserSchema.model_validate(user, from_attributes=True).model_dump()), token)


@router.post("/dev-login", response_model=UserSchema)
def dev_login(body: DevLoginRequest, request: Request, db: Session = Depends(get_session)):
    if not settings.dev_login:
        raise HTTPException(status_code=404)
    user = user_for_dev_login(db, body.email)
    token = create_session(db, user.id, "dev", request.headers.get("user-agent", ""))
    return signed_in(JSONResponse(UserSchema.model_validate(user, from_attributes=True).model_dump()), token)


@router.post("/logout", response_model=OkResponse)
def logout(request: Request, db: Session = Depends(get_session)):
    token = request.cookies.get(COOKIE_NAME)
    if token:
        delete_session(db, token)
    response = JSONResponse(OkResponse(ok=True).model_dump())
    response.headers.append("set-cookie", session_cookie_header("", max_age=0))
    return response


@router.get("/handoff")
def handoff(request: Request, user: User | None = Depends(optional_user)):
    """Reached on a previous hostname (lyric.tjia.dev, lyrics.tjia.dev — Caddy sends
    every request there). Cookies are per host, so without this every browser, the car
    included, would have to sign in again after the move to PUBLIC_BASE_URL. If this
    browser has a session here, carry it over with a single-use token."""
    public = settings.public_base_url
    if user is None or request.url.hostname == urlsplit(public).hostname:
        return RedirectResponse(f"{public}/", status_code=302)
    return RedirectResponse(f"{public}/api/auth/handoff/complete?token={quote(handoffs.issue(user.id))}", status_code=302)


@router.get("/handoff/complete")
def handoff_complete(request: Request, token: str = Query(""), db: Session = Depends(get_session)):
    user_id = handoffs.consume(token) if token else None
    if user_id is None:
        return RedirectResponse("/", status_code=302)
    session_token = create_session(db, user_id, "handoff", request.headers.get("user-agent", ""))
    return signed_in(RedirectResponse("/", status_code=302), session_token)
