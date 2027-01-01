import asyncio
from uuid import uuid4

import pytest
from sqlalchemy.exc import OperationalError
from sqlmodel import Session, select

from app.auth.service import create_session, user_for_dev_login
from app.core.db import engine, init_db
from app.core.nowplaying import RESUBSCRIBE, Broadcaster, NowPlaying
from app.lyrics.models import LyricsText
from app.rooms import admission, runtime, store, upstream
from app.rooms.models import Room
from app.rooms.routes import rooms
from app.rooms.schemas import RoomFence, RoomPresentationUpdate, RoomStart
from app.rooms.security import code_hash, verify
from app.rooms.service import RoomService
from app.rooms.store import Owner, now_ms
from tests.conftest import sign_in

BASE = "/api/rooms"
ORIGIN = {"Origin": "http://testserver"}
TAB = "owner-test-tab-0001"
OTHER_TAB = "other-test-tab-0002"
WAITING = {"mode": "waiting"}


def bearer(grant):
    return {"Authorization": f"Bearer {grant}"}


def post(client, path, body):
    return client.post(BASE + path, json=body, headers=ORIGIN)


def patch(client, body):
    return client.patch(BASE + "/current/presentation", json=body, headers=ORIGIN)


def fence(invite, sequence=1, tab=TAB):
    return {"tab_id": tab, "generation": invite["room"]["lease"]["generation"], "sequence": sequence}


def start(client, presentation=WAITING):
    resp = post(client, "", {"tab_id": TAB, "presentation": presentation})
    assert resp.status_code == 200, resp.text
    return resp.json()


def test_session_scope_origin_fencing_rotation_and_guest_terminal(app_client):
    host, guest, other, device = (app_client() for _ in range(4))
    for client, email in [(host, "room-api@example.com"), (device, "room-api@example.com"), (other, "room-other@example.com")]:
        sign_in(client, email)

    assert host.post(BASE, json={"tab_id": TAB, "presentation": WAITING}).status_code == 403
    invite = start(host)
    room_id = invite["room"]["id"]
    assert invite["room"]["alias"] is None
    assert post(host, "", {"tab_id": TAB, "presentation": WAITING}).status_code == 409
    assert other.get(BASE + "/current", params={"tab_id": TAB}).json() is None
    assert device.get(BASE + "/current", params={"tab_id": TAB}).json()["lease"] is None
    assert post(device, "/current/lease", {"tab_id": OTHER_TAB}).status_code == 409
    assert post(device, "/current/rotate", fence(invite)).status_code == 409
    assert post(host, "/current/qr", {"code": invite["code"]}).headers["Content-Type"] == "image/svg+xml"

    code = invite["code"]
    with Session(engine) as db:
        row = db.get(Room, room_id)
        assert row.invite_hash == code_hash(code) and code not in row.invite_hash
    response = guest.post(BASE + "/join", json={"code": f" {code[:3].lower()}-{code[3:]} "})
    assert response.headers["Cache-Control"] == "private, no-store"
    grant = response.json()["grant"]
    assert verify(grant).room_id == room_id
    assert guest.get(BASE + "/time", headers=bearer(grant)).status_code == 200

    rotated = post(host, "/current/rotate", fence(invite)).json()
    assert rotated["room"]["code_version"] == 2
    assert rotated["room"]["expires_at_ms"] == invite["room"]["expires_at_ms"]
    assert post(host, "/current/rotate", fence(invite)).status_code == 409
    assert guest.post(BASE + "/join", json={"code": code}).status_code == 404
    refreshed = guest.post(BASE + "/join", json={}, headers=bearer(grant)).json()["grant"]
    assert verify(refreshed).tab_id == verify(grant).tab_id
    assert guest.request("DELETE", BASE + "/current", json=fence(invite, 2), headers=ORIGIN).status_code == 401

    assert host.request("DELETE", BASE + "/current", json=fence(invite, 2), headers=ORIGIN).status_code == 204
    assert guest.get(BASE + "/lyrics?revision=1", headers=bearer(grant)).status_code == 410
    terminal = guest.get(BASE + "/stream", headers=bearer(grant))
    assert terminal.status_code == 200
    assert 'event: snapshot' in terminal.text and '"availability":"ended"' in terminal.text
    assert guest.post(BASE + "/join", json={"code": rotated["code"]}).json() == {
        "state": "ended", "grant": None, "expires_at_ms": None,
    }


def test_expired_lease_takeover_and_session_logout(app_client, monkeypatch):
    host, replacement = app_client(), app_client()
    for client in (host, replacement):
        sign_in(client, "room-lease@example.com")
    invite = start(host)
    generation = fence(invite)["generation"]
    clock = invite["room"]["lease"]["expires_at_ms"] + 1
    monkeypatch.setattr(store, "now_ms", lambda: clock)
    # The holding tab couldn't renew in time (a deploy): it may still renew, same generation.
    renewed = post(host, "/current/lease", {"tab_id": TAB, "generation": generation})
    assert renewed.status_code == 200 and renewed.json()["lease"]["generation"] == generation
    assert post(host, "/current/rotate", fence(invite)).status_code == 200  # and write again
    assert post(replacement, "/current/lease", {"tab_id": OTHER_TAB}).status_code == 409  # still held
    clock = renewed.json()["lease"]["expires_at_ms"] + 1
    taken = post(replacement, "/current/lease", {"tab_id": OTHER_TAB}).json()
    assert taken["lease"]["generation"] == fence(invite)["generation"] + 1
    assert taken["lease"]["sequence"] == 0
    # Taken over: the old tab's renewal and writes are refused.
    assert post(host, "/current/lease", {"tab_id": TAB, "generation": generation}).status_code == 409
    assert post(host, "/current/rotate", fence(invite, 2)).status_code == 409
    replacement.post("/api/auth/logout")
    assert post(replacement, "/current/rotate", {"tab_id": OTHER_TAB, "generation": taken["lease"]["generation"], "sequence": 1}).status_code == 401


def test_owner_takes_over_a_running_lease_by_a_tap(app_client, monkeypatch):
    host, phone, other, guest = (app_client() for _ in range(4))
    for client, email in [(host, "room-takeover@example.com"), (phone, "room-takeover@example.com"),
                          (other, "room-takeover-other@example.com")]:
        sign_in(client, email)
    invite = start(host)
    old = fence(invite)["generation"]
    grant = guest.post(BASE + "/join", json={"code": invite["code"]}).json()["grant"]
    takeover = {"tab_id": OTHER_TAB, "takeover": True}

    # Refused: cross-origin, a guest's grant or no session, another account, a takeover with a generation.
    assert phone.post(BASE + "/current/lease", json=takeover).status_code == 403
    assert guest.post(BASE + "/current/lease", json=takeover, headers={**ORIGIN, **bearer(grant)}).status_code == 401
    assert app_client().post(BASE + "/current/lease", json=takeover, headers=ORIGIN).status_code == 401
    assert post(other, "/current/lease", takeover).status_code == 404
    assert post(phone, "/current/lease", {**takeover, "generation": old}).status_code == 422
    assert post(phone, "/current/lease", {"tab_id": OTHER_TAB}).status_code == 409  # no takeover: still held
    assert host.get(BASE + "/current", params={"tab_id": TAB}).json()["lease"]["generation"] == old

    taken = post(phone, "/current/lease", takeover)
    assert taken.status_code == 200
    lease = taken.json()["lease"]
    assert lease["generation"] == old + 1 and lease["sequence"] == 0
    assert patch(phone, {
        "tab_id": OTHER_TAB, "generation": lease["generation"], "sequence": 1, "presentation": WAITING,
    }).status_code == 200

    # The old holder learns it from its status poll, and its renewal and writes are refused.
    seen = host.get(BASE + "/current", params={"tab_id": TAB}).json()
    assert seen["lease"] is None and seen["can_resume"] is False
    assert post(host, "/current/lease", {"tab_id": TAB, "generation": old}).status_code == 409
    assert patch(host, {**fence(invite, 5), "presentation": WAITING}).status_code == 409
    assert post(host, "/current/rotate", fence(invite, 6)).status_code == 409
    assert host.request("DELETE", BASE + "/current", json=fence(invite, 7), headers=ORIGIN).status_code == 409
    # Even after the new lease ran out, the old generation stays refused.
    clock = lease["expires_at_ms"] + 1
    monkeypatch.setattr(store, "now_ms", lambda: clock)
    assert post(host, "/current/lease", {"tab_id": TAB, "generation": old}).status_code == 409

    # The first screen takes it back by a tap; the phone is the observer now.
    back = post(host, "/current/lease", {"tab_id": TAB, "takeover": True}).json()["lease"]
    assert back["generation"] == old + 2
    assert post(phone, "/current/lease", {"tab_id": OTHER_TAB, "generation": lease["generation"]}).status_code == 409
    # A takeover by the holder itself is a plain renewal.
    again = post(host, "/current/lease", {"tab_id": TAB, "takeover": True}).json()["lease"]
    assert again["generation"] == back["generation"]


def test_join_miss_budget_and_validation_does_not_echo_secret(app_client, monkeypatch):
    client = app_client()
    service = RoomService()
    monkeypatch.setattr(rooms, "admission", service.admission)
    for _ in range(10):
        assert client.post(BASE + "/join", json={"code": "invalid"}).status_code == 404
    resp = client.post(BASE + "/join", json={"code": "invalid"})
    assert (resp.status_code, resp.headers["Retry-After"]) == (429, "600")
    assert "private, no-store" == resp.headers["Cache-Control"]
    resp = client.post(BASE + "/join", json={"grant": "sensitive-invalid-input"})
    assert resp.status_code == 422 and "sensitive-invalid-input" not in resp.text


def test_join_budgets_are_per_visitor_address(app_client, monkeypatch):
    # Every request reaches the app from the nginx container; the visitor is Cf-Connecting-Ip.
    client = app_client()
    service = RoomService()
    monkeypatch.setattr(rooms, "admission", service.admission)
    first, second = {"cf-connecting-ip": "203.0.113.7"}, {"cf-connecting-ip": "198.51.100.9"}
    for _ in range(10):
        assert client.post(BASE + "/join", json={"code": "invalid"}, headers=first).status_code == 404
    assert client.post(BASE + "/join", json={"code": "invalid"}, headers=first).status_code == 429
    assert client.post(BASE + "/join", json={"code": "invalid"}, headers=second).status_code == 404


async def test_global_miss_ceiling_refuses_only_addresses_that_missed(owner):
    service = RoomService()
    invite = await service.create(owner, model_start(WAITING))
    gate = service.admission
    for i in range(300):  # a campaign from many addresses fills the global ceiling
        with pytest.raises(admission.UnknownCode):
            await gate.join(f"10.0.{i // 250}.{i % 250}", "ZZZZZZ")
    with pytest.raises(admission.Throttled):
        await gate.join("10.0.0.1", "ZZZZZZ")  # one that missed: refused
    assert (await gate.join("192.0.2.44", invite.code)).state == "active"  # a new visitor still gets in


async def test_ipv6_visitors_share_a_budget_per_64(owner):
    service = RoomService()
    gate = service.admission
    for i in range(10):
        with pytest.raises(admission.UnknownCode):
            await gate.join(f"2001:db8:1:2::{i + 1:x}", "ZZZZZZ")
    with pytest.raises(admission.Throttled):
        await gate.join("2001:db8:1:2:ffff::9", "ZZZZZZ")
    with pytest.raises(admission.UnknownCode):
        await gate.join("2001:db8:1:3::1", "ZZZZZZ")


def test_host_clock_samples_are_throttled_before_the_session_lookup(app_client):
    client = app_client()
    sign_in(client, "room-time@example.com")
    headers = {"cf-connecting-ip": "203.0.113.50"}
    assert all(client.get(BASE + "/time", headers=headers).status_code == 200 for _ in range(30))
    assert client.get(BASE + "/time", headers=headers).status_code == 429
    anonymous = app_client()
    assert anonymous.get(BASE + "/time", headers={"cf-connecting-ip": "203.0.113.51"}).status_code == 401


@pytest.fixture
def owner():
    import hashlib

    init_db()
    with Session(engine) as db:
        user = user_for_dev_login(db, f"room-test-{uuid4().hex}@example.com")
        token = create_session(db, user.id, "dev")
        return Owner(user.id, hashlib.sha256(token.encode()).hexdigest())


def model_start(value):
    return RoomStart.model_validate({"tab_id": TAB, "presentation": value})


async def until(condition):
    """The room follows its source in a task of its own, which reads the DB in a thread."""
    async with asyncio.timeout(5):
        while not condition():
            await asyncio.sleep(0.002)


def search_value(mode="search"):
    now = now_ms()
    return {
        "mode": mode, "track": {"id": "track:song", "title": "fixture", "artist": "fixture", "duration_ms": 120_000},
        "lyrics": {"source": "lrclib", "song_id": "92346231"},
        "anchor": {"at_ms": now, "playing": True, "position_ms": 1_000, "valid_until_ms": now + 120_000},
    }


@pytest.fixture
def cached_lyrics(owner):
    with Session(engine) as db:
        if db.get(LyricsText, ("lrclib", "92346231")) is None:
            db.add(LyricsText(
                source="lrclib", song_id="92346231", lrc_text="[00:01.00]first\n[00:04.00]last",
                tlyric_text="[00:01.00]first translation", fetched_at=0,
            ))
            db.commit()


async def test_search_restoration_listen_volatile_and_live_offset(owner, cached_lyrics):
    service = RoomService()
    invite = await service.create(owner, model_start(search_value()))
    room_id = invite.room.id
    snap = service.runtime.rooms[room_id].snapshot
    assert snap.anchor.valid_until_ms == snap.anchor.at_ms + 33_000
    first_revision = snap.lyrics_revision
    await service.runtime.stop()

    restarted = RoomService()
    grant = (await restarted.admission.join("fixture", invite.code)).grant
    _, row = await restarted.admission.read(grant)
    room = await restarted.runtime.get(row)
    guest = room.add_guest("guest", now_ms() + 10_000)
    await room.resolve
    from app.preferences.models import UserPreferences
    with Session(engine) as db:
        db.add(UserPreferences(user_id=owner.id, sync_offset_ms=500))
        db.commit()
    await room.tick()
    assert room.snapshot.host_offset_ms == 500
    assert room.snapshot.anchor == snap.anchor
    assert room.snapshot.lyrics_revision != first_revision
    assert room.payload.translation_lines[0].text == "first translation"
    await restarted.present(owner, RoomPresentationUpdate.model_validate({
        **fence(invite.model_dump()), "presentation": search_value("listen"),
    }))
    assert room.snapshot.mode == "listen" and room.snapshot.anchor
    assert not (await restarted.current(owner, TAB)).needs_listen_anchor
    assert restarted.store.get(room_id).search_anchor is None
    room.remove_guest("guest", guest)
    await restarted.runtime.stop()

    after_restart = RoomService()
    assert (await after_restart.current(owner, TAB)).needs_listen_anchor
    _, row = await after_restart.admission.read(grant)
    assert (await after_restart.runtime.get(row)).snapshot.anchor is None
    await after_restart.runtime.stop()


async def test_one_upstream_per_host_replacement_switch_and_restart(owner, monkeypatch):
    service = RoomService()
    subscribed = []
    released = []
    buses = {"spotify": Broadcaster(), "feed": Broadcaster()}

    async def subscribe(user_id, source):
        subscribed.append((user_id, source))
        bus = buses[source]
        queue = bus.subscribe()

        def release(stop):
            bus.unsubscribe(queue)
            released.append((source, stop))

        return queue, release

    async def no_lyrics(*args):
        return None

    monkeypatch.setattr(upstream, "subscribe", subscribe)
    monkeypatch.setattr(runtime.lyrics, "automatic", no_lyrics)
    invite = await service.create(owner, model_start({"mode": "live", "source": "spotify"}))
    grant = (await service.admission.join("fixture", invite.code)).grant
    assert subscribed == []
    _, row = await service.admission.read(grant)
    room = await service.runtime.get(row)
    first = room.add_guest("tab-0", now_ms() + 30_000)
    for i in range(1, 20):
        room.add_guest(f"tab-{i}", now_ms() + 30_000)
    await until(lambda: room.release)
    assert subscribed == [(owner.id, "spotify")]
    with pytest.raises(runtime.RoomFull):
        room.add_guest("new-tab", now_ms() + 30_000)
    replacement = room.add_guest("tab-0", now_ms() + 30_000)
    room.remove_guest("tab-0", first)
    assert room.guests["tab-0"] is replacement and room.snapshot.viewer_count == 20

    buses["spotify"].publish(RESUBSCRIBE)
    await until(lambda: released)
    assert released == [("spotify", "grace")]
    # The real Spotify registry gives the next consumer a fresh broadcaster after RESUBSCRIBE.
    buses["spotify"] = Broadcaster()
    await room.tick()
    await until(lambda: room.release)
    assert subscribed[-1] == (owner.id, "spotify") and len(subscribed) == 2
    await service.present(owner, RoomPresentationUpdate.model_validate({
        **fence(invite.model_dump()), "presentation": {"mode": "live", "source": "feed"},
    }))
    assert released[-1] == ("spotify", "switch")
    await until(lambda: room.release)
    assert subscribed[-1] == (owner.id, "feed")
    buses["spotify"].publish(NowPlaying(True, "old", "old", "", None, 20_000, 0, now_ms() / 1000))
    buses["feed"].publish(NowPlaying(True, "new", "new", "", None, 20_000, 0, now_ms() / 1000, source="feed"))
    await until(lambda: room.snapshot.track)
    assert room.snapshot.track.id == "new"
    assert room.snapshot.epoch > invite.room.epoch
    for tab, viewer in list(room.guests.items()):
        room.remove_guest(tab, viewer)
    assert released[-1] == ("feed", "now")
    await service.runtime.stop()

    before = len(subscribed)
    restarted = RoomService()
    _, row = await restarted.admission.read(grant)
    assert len(subscribed) == before
    restored = await restarted.runtime.get(row)
    restored.add_guest("new", now_ms() + 30_000)
    restored.add_guest("another", now_ms() + 30_000)
    await until(lambda: restored.release)
    assert subscribed[before:] == [(owner.id, "feed")]
    await restarted.end(owner, RoomFence.model_validate(fence(invite.model_dump(), 2)))
    assert released[-1] == ("feed", "now") and restored.snapshot.availability == "ended"


async def test_grant_renewal_and_room_deadline(owner, monkeypatch):
    service = RoomService()
    invite = await service.create(owner, model_start(WAITING))
    initial = await service.admission.join("fixture", invite.code)
    original = verify(initial.grant)
    monkeypatch.setattr(admission, "now_ms", lambda: initial.expires_at_ms + 1)
    with pytest.raises(admission.InvalidGrant):
        await service.admission.read(initial.grant)
    refreshed = await service.admission.refresh("fixture", initial.grant)
    assert verify(refreshed.grant).tab_id == original.tab_id
    monkeypatch.setattr(admission, "now_ms", lambda: invite.room.expires_at_ms)
    assert (await service.admission.refresh("fixture", refreshed.grant)).state == "ended"
    assert (await service.admission.join("fixture", invite.code)).state == "ended"
    monkeypatch.setattr(store, "now_ms", lambda: invite.room.expires_at_ms)
    service.store.sweep()
    row = service.store.get(invite.room.id)
    assert row.ended_at_ms == invite.room.expires_at_ms and row.search_anchor is None


def test_account_deletion_removes_the_room(app_client):
    host, guest = app_client(), app_client()
    sign_in(host, "room-delete@example.com")
    invite = start(host)
    grant = guest.post(BASE + "/join", json={"code": invite["code"]}).json()["grant"]
    assert host.delete("/api/account").status_code == 200
    with Session(engine) as db:
        assert db.get(Room, invite["room"]["id"]) is None
    assert guest.post(BASE + "/join", json={"code": invite["code"]}).status_code == 404
    assert guest.get(BASE + "/lyrics?revision=1", headers=bearer(grant)).status_code == 410


async def test_live_host_offset_adds_the_owners_timing_for_the_shown_track(owner, monkeypatch):
    from app.preferences.models import UserPreferences
    from app.preferences.service import set_track_offset

    async def no_lyrics(*args):
        return None

    bus = Broadcaster()
    async def subscribe(user_id, source):
        return bus.subscribe(), lambda stop: None

    monkeypatch.setattr(upstream, "subscribe", subscribe)
    monkeypatch.setattr(runtime.lyrics, "automatic", no_lyrics)
    with Session(engine) as db:
        db.add(UserPreferences(user_id=owner.id, sync_offset_ms=500))
        db.commit()
        set_track_offset(db, owner.id, "feed:aligned", 1_250)
    service = RoomService()
    invite = await service.create(owner, model_start({"mode": "live", "source": "feed"}))
    _, row = await service.admission.read((await service.admission.join("fixture", invite.code)).grant)
    room = await service.runtime.get(row)
    room.add_guest("tab", now_ms() + 30_000)

    async def play(track_id):
        bus.publish(NowPlaying(True, track_id, track_id, "a", None, 200_000, 1_000, now_ms() / 1000, source="feed"))
        await until(lambda: room.snapshot.track and room.snapshot.track.id == track_id)

    await play("feed:aligned")
    assert room.snapshot.host_offset_ms == 1_750  # in the snapshot with the frame, not a tick later
    await play("feed:other")
    assert room.snapshot.host_offset_ms == 500
    await play("feed:aligned")
    with Session(engine) as db:
        set_track_offset(db, owner.id, "feed:aligned", -300)
    await room.tick()
    assert room.snapshot.host_offset_ms == 200
    await service.present(owner, RoomPresentationUpdate.model_validate({
        **fence(invite.model_dump()), "presentation": search_value(),
    }))
    assert room.snapshot.host_offset_ms == 500  # Search: the global only
    await service.runtime.stop()


async def test_maintenance_goes_on_after_a_sweep_that_fails(monkeypatch):
    runtimes, sweeps = RoomService().runtime, []

    def sweep():
        sweeps.append(1)
        if len(sweeps) == 1:
            raise OperationalError("DELETE", {}, Exception("database is locked"))

    monkeypatch.setattr(runtimes.store, "sweep", sweep)
    monkeypatch.setattr("app.rooms.runtime.CHECK_SECONDS", 0)
    task = asyncio.create_task(runtimes.maintain())
    await until(lambda: len(sweeps) >= 2)
    task.cancel()
