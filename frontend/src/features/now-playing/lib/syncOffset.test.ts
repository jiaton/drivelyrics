import { describe, expect, it } from "vitest";
import { formatOffset, stepOffset } from "./syncOffset";

describe("formatOffset", () => {
  it("shows halves with one decimal, quarters with two, a real minus", () => {
    expect(formatOffset(0)).toBe("0 s");
    expect(formatOffset(500)).toBe("+0.5 s");
    expect(formatOffset(-250)).toBe("−0.25 s");
    expect(formatOffset(1750)).toBe("+1.75 s");
    expect(formatOffset(-3000)).toBe("−3.0 s");
  });
});

describe("stepOffset", () => {
  it("moves a quarter second and stays within ±3 s", () => {
    expect(stepOffset(0, 1)).toBe(250);
    expect(stepOffset(0, -1)).toBe(-250);
    expect(stepOffset(3000, 1)).toBe(3000);
    expect(stepOffset(-3000, -1)).toBe(-3000);
  });
});
