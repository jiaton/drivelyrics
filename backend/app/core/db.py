from collections.abc import Callable
from typing import TypeVar

from sqlalchemy import event
from sqlmodel import Session, create_engine
from starlette.concurrency import run_in_threadpool

from app.core.config import settings

T = TypeVar("T")

# DB work runs in worker threads, never on the event loop (see run_db). There are 40 of
# them (anyio's default), so 40 + 40 connections is room for each to hold two: no thread
# ever waits for another one's. 20 stay open between requests (opening one costs more than
# most queries, and SQLite checkpoints the WAL, an fsync, whenever the last one closes).
engine = create_engine(f"sqlite:///{settings.database_path}", pool_size=20, max_overflow=60, pool_timeout=5)


# pysqlite's own transaction handling skips DDL (a DROP TABLE commits on the spot), so
# a failed migration couldn't roll back. SQLAlchemy's documented fix: turn pysqlite's
# handling off and emit BEGIN ourselves.
@event.listens_for(engine, "connect")
def _sqlite_pragmas(dbapi_conn, _record):
    dbapi_conn.isolation_level = None
    cursor = dbapi_conn.cursor()
    cursor.execute("PRAGMA foreign_keys=ON")
    cursor.execute("PRAGMA journal_mode=WAL")  # SSE pollers write while requests read
    cursor.execute("PRAGMA synchronous=NORMAL")  # safe under WAL; fsync per commit is slow on the NAS
    cursor.close()


def init_db() -> None:
    from app.core.migrations import migrate

    migrate(engine)


def begin_write(db: Session) -> None:
    """Call before a session that may already have read reads-then-writes. In WAL mode
    SQLite refuses a write from a read snapshot that another connection has committed
    past: "database is locked", at once, no busy timeout. This ends the snapshot and
    starts a transaction that holds the write lock from its first read (waiting for
    another writer if there is one), so nothing can commit in between. Commit soon and
    don't await before that: everyone else's writes wait. `db` must have nothing pending."""
    db.commit()
    db.connection(execution_options={"sqlite_immediate": True})


def new_session() -> Session:
    """What it loaded stays readable after a commit and after it is closed."""
    return Session(engine, expire_on_commit=False)


async def run_db(work: Callable[[Session], T]) -> T:
    """One step of DB work for a coroutine: `work(session)` in a worker thread, with a
    session of its own that is closed before this returns. The event loop must never wait
    for a connection or for the write lock itself: whoever holds it may need the loop to
    let go. If the caller is cancelled meanwhile, `work` still runs to its end."""

    def call() -> T:
        with new_session() as db:
            return work(db)

    return await run_in_threadpool(call)


def get_session():
    """For sync (`def`) routes, which run in a worker thread. Async ones use run_db."""
    with Session(engine) as session:
        yield session


@event.listens_for(engine, "begin")
def _sqlite_begin(conn):
    conn.exec_driver_sql("BEGIN IMMEDIATE" if conn.get_execution_options().get("sqlite_immediate") else "BEGIN")
