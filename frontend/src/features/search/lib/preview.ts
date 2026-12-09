import type { LyricLine } from "../../now-playing/types";

export interface PreviewLine {
  /** The line's time in ms — or, for untimed lyrics (`synced: false`), its index. Only a key. */
  t: number;
  text: string;
  /** The translation cue at the same timestamp, if the song has one there. */
  translation?: string;
}

// Credit labels that open a line without a colon after them ("作曲 某某", "Lyrics by …";
// with a colon, LABEL_COLON below catches them). Only multi-character labels: a sung line
// may well start with 词 or 曲.
const CREDIT_WORDS =
  /^((作词|作詞|作曲|编曲|編曲|填词|填詞|制作人|製作人|监制|監製|混音|母带|母帶|和声|和聲|录音|錄音)(?=[\s/／|｜]|$)|(lyrics?|words|music|written|composed|arranged|produced|mixed|mastered|recorded) by\s)/i;

// "Label : name" lines (both colon widths): a short label before the colon, no sentence punctuation in it.
const LABEL_COLON = /^[^:：,，.。!！?？]{1,16}\s*[:：]/;

/** A credit/metadata line rather than a sung one: empty, a known credit label, or "label : name". */
export function isCreditLine(text: string): boolean {
  const s = text.trim();
  if (!s) return true;
  return CREDIT_WORDS.test(s) || LABEL_COLON.test(s);
}

const fold = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

/** The "Title - Artist" line many LRC files open with: it names the song and one of its artists. */
export function isTitleLine(text: string, song?: { title: string; artists: string[] }): boolean {
  if (!song) return false;
  const s = fold(text);
  return s.includes(fold(song.title)) && song.artists.some((a) => a.trim() && s.includes(fold(a)));
}

/**
 * The first `count` sung lines of a song for the search results' preview, credit lines
 * (and, given the song, its "Title - Artist" line) skipped, each with its translation matched by timestamp (cue counts differ, see AGENTS.md).
 * Untimed lyrics (`synced` false: `t` is each line's index) get no translation: there is no time to match by.
 */
export function previewLines(
  lyrics: { lines: LyricLine[]; translationLines: LyricLine[]; synced: boolean },
  count = 4,
  song?: { title: string; artists: string[] },
): PreviewLine[] {
  const { lines } = lyrics;
  const byTime = new Map<number, string>();
  if (lyrics.synced) for (const line of lyrics.translationLines) if (line.text.trim()) byTime.set(line.t, line.text.trim());
  const out: PreviewLine[] = [];
  for (const line of lines) {
    if (out.length >= count) break;
    if (isCreditLine(line.text) || isTitleLine(line.text, song)) continue;
    const translation = byTime.get(line.t);
    out.push(translation && !isCreditLine(translation) ? { t: line.t, text: line.text.trim(), translation } : { t: line.t, text: line.text.trim() });
  }
  return out;
}
