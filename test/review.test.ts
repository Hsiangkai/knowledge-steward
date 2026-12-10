import { describe, it, expect } from "vitest";
import { formatInterval } from "../web/src/review.ts";

const from = new Date("2026-12-09T10:00:00Z");
const after = (ms: number) => new Date(from.getTime() + ms).toISOString();
const MIN = 60_000;
const DAY = 24 * 60 * MIN;

describe("formatInterval", () => {
  it("formats short, medium and long intervals compactly", () => {
    expect(formatInterval(from, after(20_000))).toBe("<1m");
    expect(formatInterval(from, after(10 * MIN))).toBe("10m");
    expect(formatInterval(from, after(90 * MIN))).toBe("2h");
    expect(formatInterval(from, after(1 * DAY))).toBe("1d");
    expect(formatInterval(from, after(17 * DAY))).toBe("17d");
    expect(formatInterval(from, after(65 * DAY))).toBe("2mo");
    expect(formatInterval(from, after(400 * DAY))).toBe("1.1y");
  });

  it("treats past due times as now", () => {
    expect(formatInterval(from, after(-5 * MIN))).toBe("<1m");
  });
});
