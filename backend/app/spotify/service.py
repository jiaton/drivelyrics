import time
from dataclasses import dataclass

from sqlmodel import Session, delete

from app.core.config import settings
from app.core.crypto import decrypt, encrypt
from app.core.db import begin_write, engine
from app.core.one_time_states import OneTimeStates
from app.spotify.models import SpotifyApp, SpotifyToken
from app.spotify.ports import SpotifyCredentials, TokenBundle

REDIRECT_URI = f"{settings.public_base_url}/api/spotify/callback"


# --- Per-user Spotify app + token storage --------------------------------------------


@dataclass
class SpotifyStatus:
    app_configured: bool
    client_id: str
    connected: bool


class SpotifyAccounts:
    """Each user's own Spotify app credentials and OAuth tokens, encrypted at rest.
    Opens its own DB sessions because the pollers run outside any request. All of it is
    sync: coroutines call it through run_in_threadpool."""

    def status(self, user_id: int) -> SpotifyStatus:
        with Session(engine) as db:
            app = db.get(SpotifyApp, user_id)
            token = db.get(SpotifyToken, user_id)
        return SpotifyStatus(app is not None, app.client_id if app else "", token is not None)

    def credentials(self, user_id: int) -> SpotifyCredentials | None:
        with Session(engine) as db:
            app = db.get(SpotifyApp, user_id)
        return SpotifyCredentials(app.client_id, decrypt(app.client_secret_enc)) if app else None

    def save_app(self, user_id: int, client_id: str, client_secret: str) -> None:
        """A different client id means a different app: the old token belongs to the
        old app and can't be refreshed with the new one, so it goes."""
        with Session(engine) as db:
            begin_write(db)
            app = db.get(SpotifyApp, user_id)
            if app is not None and app.client_id != client_id:
                token = db.get(SpotifyToken, user_id)
                if token is not None:
                    db.delete(token)
            app = app or SpotifyApp(user_id=user_id, client_id=client_id, client_secret_enc="")
            app.client_id = client_id
            app.client_secret_enc = encrypt(client_secret)
            db.add(app)
            db.commit()

    def remove_app(self, user_id: int) -> None:
        with Session(engine) as db:
            begin_write(db)
            forget_user(db, user_id)
            db.commit()

    def load_token(self, user_id: int) -> tuple[str, str, float] | None:
        with Session(engine) as db:
            row = db.get(SpotifyToken, user_id)
        if row is None:
            return None
        return decrypt(row.access_token_enc), decrypt(row.refresh_token_enc), row.expires_at

    def save_token(self, user_id: int, bundle: TokenBundle) -> None:
        """A link the user just made."""
        with Session(engine) as db:
            begin_write(db)
            row = db.get(SpotifyToken, user_id) or SpotifyToken(user_id=user_id, access_token_enc="", refresh_token_enc="", expires_at=0)
            self._store(db, row, bundle)

    def refresh_token(self, user_id: int, used: str, bundle: TokenBundle) -> None:
        """What the refresh token `used` was exchanged for. Nothing is saved if the user
        has unlinked or linked again meanwhile."""
        with Session(engine) as db:
            begin_write(db)
            row = self._current(db, user_id, used)
            if row is not None:
                self._store(db, row, bundle)

    @staticmethod
    def _store(db: Session, row: SpotifyToken, bundle: TokenBundle) -> None:
        row.access_token_enc = encrypt(bundle.access_token)
        row.refresh_token_enc = encrypt(bundle.refresh_token)
        row.expires_at = time.time() + bundle.expires_in
        db.add(row)
        db.commit()

    @staticmethod
    def _current(db: Session, user_id: int, refresh_token: str) -> SpotifyToken | None:
        row = db.get(SpotifyToken, user_id)
        return row if row is not None and decrypt(row.refresh_token_enc) == refresh_token else None

    def expire_token(self, user_id: int) -> None:
        with Session(engine) as db:
            begin_write(db)
            row = db.get(SpotifyToken, user_id)
            if row is not None:
                row.expires_at = 0
                db.add(row)
            db.commit()

    def drop_token(self, user_id: int, refused: str) -> None:
        """Spotify refused the refresh token `refused`; a newer link stays."""
        with Session(engine) as db:
            begin_write(db)
            row = self._current(db, user_id, refused)
            if row is not None:
                db.delete(row)
            db.commit()


def forget_user(db: Session, user_id: int) -> None:
    """The user's app and its tokens; the caller commits (account deletion, too)."""
    for model in (SpotifyToken, SpotifyApp):
        db.exec(delete(model).where(model.user_id == user_id))


# User id travels through Spotify's consent screen inside the single-use state.
pending_states: OneTimeStates[int] = OneTimeStates()
