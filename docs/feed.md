# DriveLyrics integration guide

Connect a program of yours to [DriveLyrics](https://drivelyrics.com): it tells DriveLyrics
what is playing, and the user's screens show the lyrics in time with it. It works for any
player (a KTV service, a car, a home media player, a script) and needs no Spotify account.

- **You send what is playing.** One HTTPS request with a title, an artist and a position.
  DriveLyrics finds the lyrics and does the scrolling.
- **DriveLyrics never holds credentials for your player.** Your program has a token that can
  only push what is playing and receive update requests. It can't read the user's lyrics,
  settings or anything else.
- **Two calls are enough:** [link](#1-link-to-an-account) once, then
  [push](#2-push-what-is-playing) when something changes. Everything after that is optional.

Ready-made, if you don't want to write anything:

- **Home Assistant:** the
  [DriveLyrics integration](https://github.com/jiaton/drivelyrics-homeassistant), for any
  media player in Home Assistant.
- **A command that prints your player's state:** [`feed_client.py`](feed/feed_client.py),
  see [below](#ready-made-client-feed_clientpy).

The examples are for a POSIX shell. Set the base URL once (your own address if you host
DriveLyrics yourself):

```sh
BASE=https://drivelyrics.com
```

The machine-readable contract is in [Reference](#reference).

## 1. Link to an account

### One-click linking (recommended)

Like signing in a TV: your program shows a link, the user approves it in their browser, and
your program receives its own token. Nobody copies a token.

**Step 1.** Ask for a link. No authentication; `client_name` (1–40 characters) is the name
the user sees.

```sh
curl -sS "$BASE/api/feed/v1/link" \
  -H 'Content-Type: application/json' \
  -d '{"client_name": "My KTV"}'
```

```json
{
  "code": "ABCD-EFGH",
  "verify_url": "https://drivelyrics.com/link?code=ABCDEFGH",
  "poll_secret": "…",
  "interval_s": 3,
  "expires_in_s": 600
}
```

**Step 2.** Open `verify_url` for the user, or show it as a link or QR code, and show `code`
next to it. The user signs in, checks that the codes match and taps **Approve**. The same
page offers to show your feed on their screens; leave that on. Keep `poll_secret` to
yourself.

**Step 3.** Meanwhile, poll every `interval_s` seconds:

```sh
curl -sS "$BASE/api/feed/v1/link/poll" \
  -H 'Content-Type: application/json' \
  -d "{\"poll_secret\": \"$POLL_SECRET\"}"
```

| `status` | Meaning |
|---|---|
| `pending` | Not decided yet. Keep polling. |
| `approved` | `token` holds the new token (`dlf_…`). **It is handed out this once**: store it before doing anything else. |
| `denied` | The user said no. |
| `expired` | Too late (10 minutes), already handed out, or unknown. Start again from step 1. |

`token` is `null` in every answer but `approved`.

### Or: a token by hand

For a script of your own. Signed in, open [drivelyrics.com/feed](https://drivelyrics.com/feed)
(Settings → Now-playing feed), enter a name under **Tokens** and tap **Create token**. It is
shown once. Then choose **Settings → Now playing from → Feed**; an account with no Spotify
connected shows the feed without that.

An account can have 10 tokens, each revocable on its own. Keep a token like a password.

### Check or remove a token

```sh
curl -sS "$BASE/api/feed/v1/me" -H "Authorization: Bearer $DRIVELYRICS_TOKEN"
```

```json
{"token_name": "My KTV", "feed_selected": true}
```

`feed_selected: false` means the user's screens show Spotify at the moment. Your pushes are
accepted but not shown; tell the user to switch **Now playing from** to **Feed**.

When your program is uninstalled or unlinked, revoke its token:

```sh
curl -sS -X DELETE "$BASE/api/feed/v1/me" -H "Authorization: Bearer $DRIVELYRICS_TOKEN"
```

This answers `{"ok": true}`. The token's open event streams end at once, and any further
request with it gets `401`.

## 2. Push what is playing

```sh
curl -sS "$BASE/api/feed/v1/now-playing" \
  -H "Authorization: Bearer $DRIVELYRICS_TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"playing": true, "title": "Bohemian Rhapsody", "artist": "Queen", "duration_ms": 354000, "position_ms": 0}'
```

With a DriveLyrics screen open, the song appears at once.

| Field | Type | |
|---|---|---|
| `playing` | bool | **Required.** |
| `title` | string | **Required while playing.** At most 300 characters. |
| `artist` | string | Send it whenever you know it: matching relies on it. Several artists as `"A, B"`. At most 300 characters. |
| `album` | string | At most 300 characters. |
| `duration_ms` | int | Send it whenever you know it: it picks the right version of a song, and tells DriveLyrics when the track ends. |
| `position_ms` | int | Where playback is. Omitted on a new track: 0. Omitted on the same track: carries on from the last push. |
| `measured_at` | int | Unix time in ms at which `position_ms` was read, if that wasn't just now. Ignored when it is more than 5 minutes off the server's clock. |
| `source` | string | A label only the user sees, such as `"KTV"`. At most 40 characters. |
| `fetch_id` | string | The `id` of the [fetch event](#3-optional-be-asked-for-updates) you are answering, if any. |
| `limited` | string | `"hourly"` or `"monthly"`: you answered from memory because your own read limit is reached. The user's screens say so. Leave it out otherwise. |

`duration_ms` and `position_ms` go from 0 to 86,400,000 (24 hours). Unknown fields are
ignored.

**Pushing on change is enough.** Push when the track changes, on pause, on resume and on
seek. In between, screens run on their own clock, so don't push the position every second.
Every push replaces the one before, so send all the fields you know each time. For a pause,
`{"playing": false}` alone is accepted: it keeps the last title, artist and position.

What was last pushed is kept in memory only, and a screen opened more than 10 minutes after
the last push starts empty. If reading your player is free, push the current state again
every minute or so: that covers a DriveLyrics restart, very long tracks and long pauses.
Pushes are free and don't count towards the user's limits.

The answer is `200` with:

```json
{"watching": true, "next_fetch_in_ms": 354750}
```

- `watching`: a screen that shows this feed is open right now.
- `next_fetch_in_ms`: when DriveLyrics would next like an update. A program that polls its
  player can use it as a timer. `null` means nothing is needed now.

### A complete example in Python

Links, waits for approval, stores the token, then pushes one song. Python 3.9+, standard
library only.

```python
import json, os, pathlib, time, urllib.request

BASE = os.environ.get("BASE", "https://drivelyrics.com")
TOKEN_FILE = pathlib.Path("drivelyrics-token")

def call(path, body, token=None):
    headers = {"Content-Type": "application/json", "User-Agent": "my-ktv/1"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    request = urllib.request.Request(BASE + path, json.dumps(body).encode(), headers)
    with urllib.request.urlopen(request, timeout=15) as response:
        return json.load(response)

def link():
    started = call("/api/feed/v1/link", {"client_name": "My KTV"})
    print(f"Open {started['verify_url']} and check the code {started['code']}", flush=True)
    while True:
        time.sleep(started["interval_s"])
        result = call("/api/feed/v1/link/poll", {"poll_secret": started["poll_secret"]})
        if result["status"] == "approved":
            return result["token"]
        if result["status"] != "pending":
            raise SystemExit(f"not linked: {result['status']}")

if not TOKEN_FILE.exists():
    TOKEN_FILE.touch(mode=0o600)
    try:
        TOKEN_FILE.write_text(link())
    except BaseException:
        TOKEN_FILE.unlink()
        raise

song = {"playing": True, "title": "Bohemian Rhapsody", "artist": "Queen", "duration_ms": 354000, "position_ms": 0}
print(call("/api/feed/v1/now-playing", song, TOKEN_FILE.read_text()))
```

## 3. Optional: be asked for updates

Skip this if your program knows when its player changes. It is for players that have to be
*read*, above all where each read costs money: DriveLyrics asks at the right moments, about
once per track and only while a screen is open. On each **fetch** event, read the player once
and push. Your side needs no timers.

Your program opens a connection and keeps it open. It goes *out* from your side, so nothing
has to be reachable from the internet:

```sh
curl -sSN "$BASE/api/feed/v1/events" \
  -H "Authorization: Bearer $DRIVELYRICS_TOKEN" -H 'Accept: text/event-stream'
```

```
event: fetch
data: {"type":"fetch","id":"k3J9xQ2a","reason":"track_ending","at":1760000000000}
```

| `type` | What to do |
|---|---|
| `fetch` | Read the player once and push, with the event's `id` as `fetch_id`. |
| `stop` | Nothing: nobody is watching any more. The next fetch comes when someone is. |
| `ping` | Nothing. A test, sent only to [webhooks](#4-webhook-only-if-you-cant-hold-a-connection). |

Ignore event types you don't know. `at` is Unix time in ms.

- This is a [Server-Sent Events](https://html.spec.whatwg.org/multipage/server-sent-events.html)
  stream. A comment line arrives every 15 seconds to keep it alive; treat a minute of silence
  as a dead connection.
- Reconnect when it drops, waiting longer each time, up to a minute. Missed events aren't
  replayed, but if a screen is open you get a fresh fetch right after connecting.
- An account can have 3 connections open, over all its programs. The next one gets `429`.

`reason` says why DriveLyrics asks. Treat all of them the same; more may be added:

| `reason` | When |
|---|---|
| `opened` | A screen opened, or your program reconnected while one is open. |
| `track_ending` | 0.75 s after the track should have ended, so the answer is already the next one. |
| `refresh` | The user tapped refresh. Taps within 1.5 s become one fetch. |
| `retry` | A fetch got no push within 15 s. Sent 30 s after that fetch, then every 60 s. |
| `skip_check` | Every 30 or 60 s while playing, if the user turned it on. Also every 30 s for a playing track pushed without `duration_ms`, or one still playing past its end. |
| `paused_check` | Every 60 or 120 s while paused, if the user turned it on. |

### Ready-made client: `feed_client.py`

[`feed_client.py`](feed/feed_client.py) (Python 3.9+, standard library only) does this
section for you. On every fetch it runs your command, which prints the player's state as one
JSON object in the push format, and pushes that:

```sh
DRIVELYRICS_TOKEN=dlf_… python3 feed_client.py --command "./read-player.sh"
```

## 4. Webhook: only if you can't hold a connection

For a receiver such as a serverless function. The user enters its URL at
[drivelyrics.com/feed](https://drivelyrics.com/feed) under **Webhook (optional)**, and
DriveLyrics POSTs the same events there. You still answer a fetch by
[pushing](#2-push-what-is-playing); the response body is never read.

```
Content-Type: application/json
X-DriveLyrics-Event: fetch
X-DriveLyrics-Timestamp: 1760000000123
X-DriveLyrics-Signature: sha256=<hex HMAC-SHA256 of "<timestamp>.<body>", keyed with the signing secret>
```

The signing secret is shown once, when the webhook is first saved, and again when the user
makes a new one. Check every request against the raw body:

```python
import hashlib, hmac, time

def verify(secret: str, timestamp: str, body: bytes, signature: str) -> bool:
    if abs(time.time() * 1000 - int(timestamp)) > 300_000:  # older than 5 minutes
        return False
    expected = "sha256=" + hmac.new(secret.encode(), timestamp.encode() + b"." + body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, signature)
```

- `https://` only, with a valid certificate, on a public internet address. LAN, loopback and
  link-local addresses are refused, and so are credentials in the URL. Redirects aren't
  followed.
- Answer with a 2xx status within 5 seconds. Anything else is a failure; after 10 in a row the
  webhook is paused until the user saves it again.
- **Send test** on that page sends a `ping`.
- If you host DriveLyrics yourself, `FEED_WEBHOOK_ALLOW_HOSTS` (host names, comma-separated)
  allows private hosts, and plain `http://` to them.

## 5. Limits, errors and revoking

**Request limits.** Over one of these, the answer is `429`:

| Request | Limit |
|---|---|
| `POST /v1/now-playing` | One every 0.5 s per account. A refused push is dropped, so send the latest state again after half a second. |
| `GET /v1/events` | 3 open connections per account. |
| `POST /v1/link` | One every 2 s per IP address. |
| `POST /v1/link/poll` | One every `interval_s` (3 s) per link. |

**Fetch limits.** Reading a player can cost the user money, so they set how often DriveLyrics
may ask. The defaults are 800 fetches a calendar month (UTC), and 60 an hour on average with
at most 10 back to back. When a limit is reached, fetches stop and the user's screens say so;
over the monthly budget the user can still refresh by hand, confirming each time. A fetch
counts once it reached your side or may have (a webhook that timed out or answered 5xx),
whether or not you push. If each read costs money, keep a limit of your own as well, and
report it with `limited`.

**Errors** are JSON with a `detail`:

| Status | Meaning | What to do |
|---|---|---|
| `401` | The token is missing, mistyped or revoked. | Stop, and offer to link again. Don't retry. |
| `422` | The body is invalid. `detail` is a list saying which field and why. | Fix the request. |
| `429` | Over a limit above. | Wait, then try again. |
| `5xx`, or no answer | DriveLyrics is restarting or unreachable. | Try again, waiting longer each time, up to a minute. |

**Revoking.** The user can revoke a token at any time at
[drivelyrics.com/feed](https://drivelyrics.com/feed), or delete their account. The token's open
event streams end at once, without a last event, and your next request gets `401`, reconnecting
included. Other tokens of the account carry on. Your program revokes its own with
[`DELETE /v1/me`](#check-or-remove-a-token).

## 6. Show the lyrics on another screen

To put the lyrics on a TV, a KTV room's display or a guest's phone, use **Share lyrics**
(共享歌词). It is a read-only page that opens without signing in.

1. The user opens DriveLyrics signed in, goes to **Settings → Share lyrics** and starts
   sharing. They get a 6-character share code, a link and a QR code.
2. The other screen opens the link in a browser, or opens
   [drivelyrics.com/r](https://drivelyrics.com/r) and enters the code:

```
https://drivelyrics.com/r/ABC234
```

A guest sees the current song, its lyrics scrolling in time, the name the host chose to show
and how many screens are watching. Each screen can adjust its own timing and turn translation
or Jyutping on. There is no sound, and guests can't change anything for the host.

- While the host shares their live lyrics, guests follow what your program pushes. The host's
  own screen can be closed. Send `duration_ms`: without it, or while paused, guests keep a
  song for only 2 minutes after your last push.
- One share per account at a time, up to 20 guest screens. It ends when the user stops it, or
  after 14 days.
- Anyone with the code can watch, so treat it like an invitation. If the user makes a new
  code, the old one stops letting people in; screens already watching stay.
- There is no public API to start a share or read its code. The user starts it and passes the
  link on.

## Reference

Everything your program calls is under `https://drivelyrics.com/api/feed/v1/`:

| Endpoint | Auth | JSON Schema |
|---|---|---|
| `POST /link` | none | [request](feed/v1/link-start.schema.json), [response](feed/v1/link-started.schema.json) |
| `POST /link/poll` | none | [request](feed/v1/link-poll.schema.json), [response](feed/v1/link-poll-result.schema.json) |
| `GET /me` | token | [response](feed/v1/me.schema.json) |
| `DELETE /me` | token | `{"ok": true}` |
| `POST /now-playing` | token | [request](feed/v1/push.schema.json), [response](feed/v1/push-response.schema.json) |
| `GET /events` | token | [event](feed/v1/event.schema.json), also the webhook body |

"Token" is the header `Authorization: Bearer dlf_…`. Example bodies are in
[`feed/v1/examples/`](feed/v1/examples/).

The OpenAPI document is at
[`https://drivelyrics.com/api/openapi.json`](https://drivelyrics.com/api/openapi.json). It
describes the whole app, but **only `/api/feed/v1/` is a public contract**. The other paths
serve DriveLyrics' own pages and change without notice.

**Versioning.** Within v1, fields, event types and reasons are only ever added. Ignore what
you don't know. An incompatible change would come as v2, next to v1 for a transition period.
