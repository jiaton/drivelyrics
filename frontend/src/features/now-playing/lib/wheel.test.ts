import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { rubberBand } from "./fling";
import { WHEEL_LINE_PX, WHEEL_REST_MS, WheelRest, handlesWheel, unRubberBand, wheelDeltaPx, wheelStep } from "./wheel";

const ev = (deltaY: number, extra: Partial<WheelEvent> = {}) => ({ deltaX: 0, deltaY, deltaMode: 0, ctrlKey: false, ...extra });

describe("handlesWheel", () => {
  it("takes vertical scrolling", () => {
    expect(handlesWheel(ev(100))).toBe(true);
    expect(handlesWheel(ev(-3, { deltaX: 1 }))).toBe(true);
  });
  it("leaves ctrl+wheel (pinch-zoom, browser zoom) alone", () => {
    expect(handlesWheel(ev(100, { ctrlKey: true }))).toBe(false);
  });
  it("ignores sideways-only and empty scrolling", () => {
    expect(handlesWheel(ev(2, { deltaX: 30 }))).toBe(false);
    expect(handlesWheel(ev(0, { deltaX: 0 }))).toBe(false);
  });
});

describe("wheelDeltaPx", () => {
  it("passes pixels through", () => {
    expect(wheelDeltaPx({ deltaY: -120, deltaMode: 0 }, 800)).toBe(-120);
  });
  it("turns lines into pixels: a 3-line notch ≈ 100 px", () => {
    expect(wheelDeltaPx({ deltaY: 3, deltaMode: 1 }, 800)).toBeCloseTo(3 * WHEEL_LINE_PX);
    expect(wheelDeltaPx({ deltaY: 3, deltaMode: 1 }, 800)).toBeCloseTo(100);
  });
  it("turns pages into viewport heights", () => {
    expect(wheelDeltaPx({ deltaY: -1, deltaMode: 2 }, 640)).toBe(-640);
  });
});

describe("wheelStep", () => {
  const [min, max, dim] = [-1000, 0, 800];
  it("scrolling down moves the lyrics up, 1:1 inside the bounds", () => {
    expect(wheelStep(-500, 100, min, max, dim)).toEqual({ raw: -600, shown: -600 });
    expect(wheelStep(-500, -40, min, max, dim)).toEqual({ raw: -460, shown: -460 });
  });
  it("resists past either end, more the further it goes, never past the dimension", () => {
    const a = wheelStep(0, -100, min, max, dim);
    const b = wheelStep(a.raw, -100, min, max, dim);
    expect(a.raw).toBe(100);
    expect(a.shown).toBeGreaterThan(0);
    expect(a.shown).toBeLessThan(100);
    expect(b.shown - a.shown).toBeLessThan(a.shown);
    let raw = min;
    for (let i = 0; i < 1000; i++) raw = wheelStep(raw, 50, min, max, dim).raw;
    const far = wheelStep(raw, 50, min, max, dim).shown;
    expect(far).toBeLessThan(min);
    expect(far).toBeGreaterThan(min - dim);
  });
});

describe("unRubberBand", () => {
  it("inverts rubberBand", () => {
    for (const raw of [-1400, -1050, -500, 0, 30, 400]) {
      expect(unRubberBand(rubberBand(raw, -1000, 0, 800), -1000, 0, 800)).toBeCloseTo(raw, 6);
    }
  });
});

describe("WheelRest", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("fires once, WHEEL_REST_MS after the last event, however many came", () => {
    const onRest = vi.fn();
    const rest = new WheelRest(onRest);
    // A trackpad: an event every 16 ms for a second (with its inertial tail).
    for (let i = 0; i < 60; i++) {
      rest.push();
      vi.advanceTimersByTime(16);
    }
    expect(onRest).not.toHaveBeenCalled();
    expect(rest.active).toBe(true);
    vi.advanceTimersByTime(WHEEL_REST_MS - 17);
    expect(onRest).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(onRest).toHaveBeenCalledTimes(1);
    expect(rest.active).toBe(false);
    vi.advanceTimersByTime(10_000);
    expect(onRest).toHaveBeenCalledTimes(1);
  });

  it("a mouse's notches 100 ms apart are one gesture; a pause starts another", () => {
    const onRest = vi.fn();
    const rest = new WheelRest(onRest);
    for (let i = 0; i < 4; i++) {
      rest.push();
      vi.advanceTimersByTime(100);
    }
    expect(onRest).not.toHaveBeenCalled();
    vi.advanceTimersByTime(WHEEL_REST_MS);
    expect(onRest).toHaveBeenCalledTimes(1);
    rest.push();
    vi.advanceTimersByTime(WHEEL_REST_MS);
    expect(onRest).toHaveBeenCalledTimes(2);
  });

  it("cancel drops the pending rest", () => {
    const onRest = vi.fn();
    const rest = new WheelRest(onRest);
    rest.push();
    rest.cancel();
    vi.advanceTimersByTime(1000);
    expect(onRest).not.toHaveBeenCalled();
    expect(rest.active).toBe(false);
  });
});
