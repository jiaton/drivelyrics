"""Deleting an account touches every domain that keeps per-user rows; this module is
only the order of those calls (rows referencing users.id before the user itself)."""

from sqlmodel import Session

from app.auth.service import delete_user
from app.core.db import begin_write, run_db
from app.feed.service import FeedRegistry
from app.feed.store import forget_user as forget_feed
from app.lyrics.service import forget_user as forget_lyrics
from app.preferences.service import delete_preferences
from app.recognize.service import forget_user as forget_recognizer_key
from app.spotify.poller import PollerRegistry
from app.spotify.service import forget_user as forget_spotify


def _delete_rows(db: Session, user_id: int) -> None:
    """One transaction, holding the write lock from the start: all of it goes or nothing
    does, and nothing of this user's can be written in between."""
    begin_write(db)
    forget_lyrics(db, user_id)
    forget_recognizer_key(db, user_id)
    delete_preferences(db, user_id)
    forget_spotify(db, user_id)  # Spotify app credentials + tokens
    forget_feed(db, user_id)  # feed tokens, settings, usage
    delete_user(db, user_id)
    db.commit()


async def delete_account(user_id: int, pollers: PollerRegistry, feeds: FeedRegistry) -> None:
    def stop() -> None:
        pollers.restart(user_id)  # stop polling Spotify for them; open screens reconnect and get 401
        feeds.forget(user_id)  # stop the feed's scheduler and drop what they pushed

    stop()
    await run_db(lambda db: _delete_rows(db, user_id))
    stop()  # a screen that reconnected meanwhile
