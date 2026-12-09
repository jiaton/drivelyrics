from sqlalchemy import Index, text
from sqlmodel import Field, SQLModel


class Room(SQLModel, table=True):
    __tablename__ = "rooms"
    __table_args__ = (
        Index("ix_rooms_active_owner", "owner_id", unique=True, sqlite_where=text("ended_at_ms IS NULL")),
    )

    id: str = Field(primary_key=True)
    owner_id: int = Field(foreign_key="users.id", ondelete="CASCADE", index=True)
    invite_hash: str = Field(unique=True)
    code_version: int = 1
    created_at_ms: int
    expires_at_ms: int
    ended_at_ms: int | None = None
    alias: str | None = None
    mode: str = "waiting"
    live_source: str | None = None
    epoch: int = 1
    host_offset_ms: int = 0
    search_anchor: str | None = None
    search_until_ms: int | None = None
    lease_session: str
    lease_tab: str
    lease_expires_ms: int
    generation: int = 1
    sequence: int = 0
