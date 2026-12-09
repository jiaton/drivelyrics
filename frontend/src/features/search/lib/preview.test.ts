import { describe, expect, it } from "vitest";
import { isCreditLine, isTitleLine, previewLines } from "./preview";

// Invented lines only: this repo is mirrored publicly, never put a real song's text here.
const l = (t: number, text: string) => ({ t, text });
const ly = (lines: { t: number; text: string }[], translationLines: { t: number; text: string }[] = [], synced = true) => ({ lines, translationLines, synced });

describe("isCreditLine", () => {
  it.each([
    "",
    "   ",
    "作词：林小风",
    "作曲 : 陈某某",
    "编曲：Some Arranger",
    "制作人 Producer：某某",
    "词/曲：王一一",
    "作曲 陈某某",
    "Lyrics by Jane Example",
    "Composed by John Sample",
    "Producer: Nobody Real",
    "Mixed by A. Person",
    "OP : Example Music Ltd.",
    "SP：示例音乐",
  ])("skips %j", (text) => expect(isCreditLine(text)).toBe(true));

  it.each([
    "曲终时你还在窗边",
    "词不达意的晚上",
    "The paper moon is folding up tonight",
    "Hold on, the light is coming: wait for me",
    "我们走过长长的街，风很轻",
    "Composer of the morning, write me a tune",
  ])("keeps %j", (text) => expect(isCreditLine(text)).toBe(false));
});

describe("previewLines", () => {
  const lines = [
    l(0, "纸月亮 - 示例歌手"),
    l(0, "作词：林小风"),
    l(500, "作曲：陈某某"),
    l(1000, ""),
    l(12_000, "纸做的月亮挂在窗边"),
    l(15_000, "风一吹它就摇一遍"),
    l(18_000, "(间奏)"),
    l(21_000, "你说等我到明天"),
    l(24_000, "明天还在很远很远"),
  ];

  it("skips credits and blank lines and stops after four", () => {
    expect(previewLines(ly(lines), 4).map((p) => p.text)).toEqual(["纸月亮 - 示例歌手", "纸做的月亮挂在窗边", "风一吹它就摇一遍", "(间奏)"]);
  });

  it("puts each translation under its line by timestamp, not by index", () => {
    const translations = [l(15_000, "One gust and it sways again"), l(12_000, "A paper moon hangs by the window")];
    const preview = previewLines(ly(lines.slice(4), translations), 3);
    expect(preview).toEqual([
      { t: 12_000, text: "纸做的月亮挂在窗边", translation: "A paper moon hangs by the window" },
      { t: 15_000, text: "风一吹它就摇一遍", translation: "One gust and it sways again" },
      { t: 18_000, text: "(间奏)" },
    ]);
  });

  it("skips the opening title line when the song is known", () => {
    const preview = previewLines(ly(lines), 2, { title: "纸月亮", artists: ["示例歌手"] });
    expect(preview.map((p) => p.text)).toEqual(["纸做的月亮挂在窗边", "风一吹它就摇一遍"]);
    expect(isTitleLine("Paper Moon (Live) - Jane Example", { title: "paper moon", artists: ["Someone", "jane example"] })).toBe(true);
    expect(isTitleLine("A paper moon over Jane's town", { title: "Paper Moon", artists: ["Jane Example"] })).toBe(false);
  });

  it("is empty when every line is a credit", () => {
    expect(previewLines(ly([l(0, "作词：某某"), l(1, "作曲：某某")]))).toEqual([]);
  });

  it("takes untimed lyrics (t = index) the same way, without translations", () => {
    // Untimed: t is the line's index, so a translation at t 1 would be a wrong match.
    const untimed = [l(0, "作词：某某"), l(1, "纸做的月亮挂在窗边"), l(2, ""), l(3, "风一吹它就摇一遍")];
    expect(previewLines(ly(untimed, [l(1, "A paper moon hangs by the window")], false), 4)).toEqual([
      { t: 1, text: "纸做的月亮挂在窗边" },
      { t: 3, text: "风一吹它就摇一遍" },
    ]);
  });
});
