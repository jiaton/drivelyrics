import re

_TAG_RE = re.compile(r"\[(\d{1,2}):(\d{1,2})(?:[.:](\d{1,3}))?\]")

# NetEase (and most other sources) bake credit lines into the LRC body itself, timed
# like real lyrics (typically at/near t=0) — not left in the [ar:]/[ti:]/[by:] header
# tags where they'd be easy to drop. Confirmed 2026-09-13: "I'll Make It Up To You" by
# Imagine Dragons opened with "作词 : Dan Reynolds/..." / "作曲 : ..." as its first two
# cues — Chinese songwriter-credit labels on an English song, displayed as if sung.
# Match on the label prefix, not language, since the same convention shows up in
# English-labeled sources too ("Lyrics by", "Composed by").
_METADATA_LINE_RE = re.compile(
    r"^\s*(作词|作曲|编曲|制作人|监制|混音|母带|和声|OP|SP|Lyrics by|Composed by|Producer)\s*[:：]",
    re.IGNORECASE,
)


def parse_lrc(raw: str) -> list[dict]:
    """Standard LRC: one or more [mm:ss.xx] tags per line, each tag its own cue point
    sharing that line's text. Metadata tags ([ar:], [ti:], [by:], [offset:], ...), lines
    with no timestamp, and credit lines timed into the lyric body (see above) are all
    dropped. Returns cues sorted by time, ms-resolution."""
    lines: list[dict] = []
    for raw_line in raw.splitlines():
        tags = list(_TAG_RE.finditer(raw_line))
        if not tags:
            continue
        text = _TAG_RE.sub("", raw_line).strip()
        if _METADATA_LINE_RE.match(text):
            continue
        for match in tags:
            minutes, seconds, frac = match.groups()
            ms = int(minutes) * 60_000 + int(seconds) * 1000
            if frac:
                ms += int(frac.ljust(3, "0")[:3])
            lines.append({"t": ms, "text": text})
    lines.sort(key=lambda c: c["t"])
    return lines


# Any time tag, including NetEase's "[00:00.00-1]" (credits it doesn't time), and a line
# that is nothing but one bracketed tag: LRC metadata ([ar:…]) or a section label ([Chorus]).
_ANY_TIME_TAG_RE = re.compile(r"\[\d{1,2}:\d{1,2}(?:[.:]\d{1,3})?(?:-\d+)?\]")
_ONLY_TAG_RE = re.compile(r"^\s*\[[^\]]*\]\s*$")


def is_synced(raw: str) -> bool:
    """Timed LRC: some cue after 00:00. Text without timestamps, or with every line at
    00:00 (NetEase's untimed lyrics), is plain."""
    return any(cue["t"] > 0 for cue in parse_lrc(raw))


def parse_plain(raw: str) -> list[dict]:
    """Untimed lyrics, one cue per line, for reading and scrolling by hand. `t` is the
    line's index — an order key, not a time — so per-line extras (Jyutping) can still be
    keyed by it. Time tags and credit lines are dropped like in parse_lrc; blank lines
    are kept (one at most in a row) because they separate verses."""
    texts: list[str] = []
    for raw_line in raw.splitlines():
        if _ONLY_TAG_RE.match(raw_line) and not _ANY_TIME_TAG_RE.match(raw_line.strip()):
            continue
        text = _ANY_TIME_TAG_RE.sub("", raw_line).strip()
        if _METADATA_LINE_RE.match(text):
            continue
        if text or (texts and texts[-1]):
            texts.append(text)
    while texts and not texts[-1]:
        texts.pop()
    return [{"t": i, "text": text} for i, text in enumerate(texts)]


def parse_lyrics(raw: str, synced: bool) -> list[dict]:
    return parse_lrc(raw) if synced else parse_plain(raw)
