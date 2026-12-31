import time

from sqlalchemy.exc import IntegrityError, OperationalError
from sqlmodel import Session, delete

from app.core.db import begin_write
from app.preferences.models import TrackSyncOffset, UserPreferences
from app.preferences.schemas import PreferencesUpdate


def get_preferences(session: Session, user_id: int) -> UserPreferences:
    prefs = session.get(UserPreferences, user_id)
    if prefs is None:
        try:
            session.add(UserPreferences(user_id=user_id))
            session.commit()
        except (IntegrityError, OperationalError):
            # A concurrent first request created the row (IntegrityError), or committed
            # after this session's read snapshot so SQLite (WAL) refuses the write
            # ("database is locked"). Either way: start over and read what's there.
            session.rollback()
        prefs = session.get(UserPreferences, user_id) or UserPreferences(user_id=user_id)
    return prefs


def update_preferences(session: Session, user_id: int, patch: PreferencesUpdate) -> UserPreferences:
    prefs = get_preferences(session, user_id)
    for field, value in patch.model_dump(exclude_unset=True, exclude_none=True).items():
        setattr(prefs, field, value)
    session.add(prefs)
    session.commit()
    session.refresh(prefs)
    return prefs


def set_now_playing_source(session: Session, user_id: int, source: str) -> bool:
    """Whether this changed the reader's choice."""
    begin_write(session)  # the request has read already, and its user's feed writes at the same time
    prefs = session.get(UserPreferences, user_id) or UserPreferences(user_id=user_id)
    changed = prefs.now_playing_source != source
    if changed:
        prefs.now_playing_source = source
        session.add(prefs)
    session.commit()
    return changed


def track_offset(session: Session, user_id: int, track_id: str | None) -> int:
    """This reader's own timing for `track_id` (0 when none)."""
    if not track_id:
        return 0
    row = session.get(TrackSyncOffset, (user_id, track_id))
    return row.offset_ms if row else 0


def set_track_offset(session: Session, user_id: int, track_id: str, offset_ms: int) -> int:
    """Stores (or, for 0, deletes) the reader's timing for one track."""
    row = session.get(TrackSyncOffset, (user_id, track_id))
    if offset_ms == 0:
        if row is not None:
            session.delete(row)
    elif row is None:
        session.add(TrackSyncOffset(user_id=user_id, track_id=track_id, offset_ms=offset_ms, updated_at=time.time()))
    else:
        row.offset_ms, row.updated_at = offset_ms, time.time()
        session.add(row)
    session.commit()
    return offset_ms


def delete_preferences(session: Session, user_id: int) -> None:
    """Account deletion: the preferences row and every per-track timing."""
    session.exec(delete(TrackSyncOffset).where(TrackSyncOffset.user_id == user_id))
    prefs = session.get(UserPreferences, user_id)
    if prefs is not None:
        session.delete(prefs)
    session.commit()
