"""Reserve the estimated cost before exposing a fetch to any receiver.

An interrupted delivery keeps its charge. A definitive failure refunds both budgets.
The attempt timestamp survives either outcome and bounds retries after a restart.
"""

from dataclasses import dataclass
from typing import Literal

from sqlmodel import Session

from app.core.db import engine
from app.feed.limits import TokenBucket
from app.feed.models import FeedDispatch, FeedSettings, FeedUsage
from app.feed import schedule


@dataclass(frozen=True)
class Block:
    reason: Literal["hourly", "monthly", "retry"]
    until_ms: float


def _bucket(row: FeedDispatch | None, cap: int, now: float) -> TokenBucket:
    if row is None:
        return TokenBucket.full(cap, now)
    bucket = TokenBucket(row.per_hour, row.tokens, row.bucket_at_ms)
    bucket.set_rate(cap, now)
    return bucket


def available(user_id: int, now: float, cap: int) -> int:
    with Session(engine) as db:
        return _bucket(db.get(FeedDispatch, user_id), cap, now).available(now)


def last_attempt(user_id: int) -> float:
    with Session(engine) as db:
        row = db.get(FeedDispatch, user_id)
        return row.last_attempt_ms if row else 0


def reserve(user_id: int, now: float, month: str, event_id: str, over_budget: bool) -> Block | None:
    with Session(engine.execution_options(sqlite_immediate=True)) as db:
        settings = db.get(FeedSettings, user_id) or FeedSettings(user_id=user_id)
        row = db.get(FeedDispatch, user_id)
        gap_until = row.last_attempt_ms + schedule.MIN_GAP_MS if row is not None else 0.0
        bucket = _bucket(row, settings.hourly_cap, now)
        # A limit is what screens are told about, so it outranks the short gap between
        # attempts: the gap alone ends within seconds and is no news to anyone.
        if bucket.available(now) < 1:
            return Block("hourly", max(bucket.next_at(now), gap_until))
        usage = db.get(FeedUsage, (user_id, month)) or FeedUsage(user_id=user_id, month=month)
        if not over_budget and usage.fetches >= settings.monthly_budget:
            return Block("monthly", max(now + 60_000, gap_until))
        if now < gap_until:
            return Block("retry", gap_until)
        bucket.take(now)
        if row is None:
            row = FeedDispatch(user_id=user_id, tokens=bucket.tokens, bucket_at_ms=bucket.at_ms, per_hour=bucket.per_hour)
        row.tokens, row.bucket_at_ms, row.per_hour = bucket.tokens, bucket.at_ms, bucket.per_hour
        row.last_attempt_ms, row.last_id = now, event_id
        usage.fetches += 1
        db.add_all([row, usage])
        db.commit()
        return None


def settle(user_id: int, month: str, event_id: str, *, refund: bool) -> None:
    with Session(engine.execution_options(sqlite_immediate=True)) as db:
        row = db.get(FeedDispatch, user_id)
        if row is None or row.last_id != event_id:
            return
        row.last_id = ""
        if refund:
            bucket = _bucket(row, row.per_hour, row.bucket_at_ms)
            row.tokens = min(bucket.capacity, row.tokens + 1)
            usage = db.get(FeedUsage, (user_id, month))
            if usage is not None and usage.fetches:
                usage.fetches -= 1
        db.commit()
