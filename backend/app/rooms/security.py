import hashlib
import hmac
import re
import secrets

from cryptography.fernet import Fernet, InvalidToken
from pydantic import BaseModel, ValidationError

from app.core.config import settings

ALPHABET = "23456789ABCDEFGHJKMNPQRSTVWXYZ"
GRANT_TTL_MS = 30 * 60_000


def _key(purpose: bytes) -> bytes:
    return hmac.digest(settings.encryption_key.encode(), b"lyric rooms " + purpose, "sha256")


def normalize(code: str) -> str:
    return re.sub(r"[\s-]", "", code).upper() if code.isascii() else ""


def new_code() -> str:
    return "".join(secrets.choice(ALPHABET) for _ in range(6))


def code_hash(code: str) -> str | None:
    raw = normalize(code)
    if len(raw) != 6 or any(char not in ALPHABET for char in raw):
        return None
    return hmac.new(_key(b"invite"), raw.encode(), hashlib.sha256).hexdigest()


class GuestGrant(BaseModel):
    room_id: str
    tab_id: str
    until_ms: int
    room_until_ms: int


def _signer() -> Fernet:
    from base64 import urlsafe_b64encode

    return Fernet(urlsafe_b64encode(_key(b"guest")))


def issue(room_id: str, deadline_ms: int, now: int, tab_id: str | None = None) -> tuple[str, int]:
    expires = min(now + GRANT_TTL_MS, deadline_ms)
    grant = GuestGrant(room_id=room_id, tab_id=tab_id or secrets.token_urlsafe(18), until_ms=expires, room_until_ms=deadline_ms)
    return _signer().encrypt(grant.model_dump_json().encode()).decode(), expires


def verify(token: str) -> GuestGrant | None:
    if len(token) > 1024:
        return None
    try:
        return GuestGrant.model_validate_json(_signer().decrypt(token.encode()))
    except (InvalidToken, ValidationError):
        return None
