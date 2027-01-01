"""Room grants and separate admission, reconnect and owner mutation budgets."""

import ipaddress

from starlette.concurrency import run_in_threadpool

from app.core.rate_limit import Window
from app.rooms.models import Room
from app.rooms.schemas import RoomJoin
from app.rooms.security import GuestGrant, code_hash, issue, verify
from app.rooms.store import RoomStore, active, now_ms


class InvalidGrant(Exception):
    pass


class UnknownCode(Exception):
    pass


class RoomEnded(Exception):
    pass


class Throttled(Exception):
    def __init__(self, seconds: int) -> None:
        self.seconds = seconds


def visitor(ip: str) -> str:
    """The key for per-address budgets: an IPv6 visitor usually holds a whole /64."""
    try:
        address = ipaddress.ip_address(ip)
    except ValueError:
        return ip
    if isinstance(address, ipaddress.IPv6Address):
        if address.ipv4_mapped is not None:
            return str(address.ipv4_mapped)
        return str(ipaddress.ip_network(f"{address}/64", strict=False))
    return str(address)


class RoomAdmission:
    def __init__(self, store: RoomStore) -> None:
        self.store = store
        self.checks = Window(30, 60)
        self.ip_misses_limit = 10
        self.ip_misses = Window(self.ip_misses_limit, 600)
        self.misses = Window(300, 600)
        self.refreshes = Window(120, 60)
        self.reconnects = Window(180, 60)
        self.rotations = Window(10, 600)
        self.writes = Window(240, 60)
        self.host_times = Window(30, 60)  # clock samples by a signed-in host, before the session lookup

    @staticmethod
    def limit(window: Window, key: str | int, seconds: int) -> None:
        if not window.allow(key):
            raise Throttled(seconds)

    @staticmethod
    def result(row: Room | None, tab: str | None = None) -> RoomJoin:
        now = now_ms()
        if not active(row, now):
            return RoomJoin(state="ended", grant=None, expires_at_ms=None)
        grant, until = issue(row.id, row.expires_at_ms, now, tab_id=tab)
        return RoomJoin(state="active", grant=grant, expires_at_ms=until)

    async def join(self, ip: str, code: str) -> RoomJoin:
        ip = visitor(ip)
        self.limit(self.checks, ip, 60)
        self._check_misses(ip)
        key = code_hash(code)
        row = await run_in_threadpool(self.store.lookup, key) if key else None
        self._check_misses(ip)  # guesses sent side by side must not all be answered
        if row is None:
            self.ip_misses.add(ip)
            self.misses.add("global")
            raise UnknownCode
        return self.result(row)

    def _check_misses(self, ip: str) -> None:
        missed = self.ip_misses.count(ip)
        # Past the global ceiling only addresses that have already missed are refused:
        # a guessing campaign can't lock everyone else out of their rooms.
        if missed >= self.ip_misses_limit or (missed and self.misses.full("global")):
            raise Throttled(600)

    def host_time(self, ip: str) -> None:
        self.limit(self.host_times, visitor(ip), 60)

    async def read(self, token: str, *, refresh: bool = False) -> tuple[GuestGrant, Room | None]:
        grant = verify(token)
        if grant is None:
            raise InvalidGrant
        now = now_ms()
        if now >= grant.room_until_ms:
            return grant, None
        row = await run_in_threadpool(self.store.get, grant.room_id)
        if not active(row, now) or row.expires_at_ms != grant.room_until_ms:
            return grant, None
        if not refresh and now >= grant.until_ms:
            raise InvalidGrant
        return grant, row

    async def refresh(self, ip: str, token: str) -> RoomJoin:
        self.limit(self.refreshes, visitor(ip), 60)
        grant, row = await self.read(token, refresh=True)
        return self.result(row, grant.tab_id)
