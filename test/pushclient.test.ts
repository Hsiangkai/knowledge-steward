import { describe, it, expect } from "vitest";
import { hourLabel, keyBytes } from "../web/src/push.ts";

describe("keyBytes", () => {
  it("decodes a base64url VAPID key", () => {
    expect([...keyBytes("AQID_-8")]).toEqual([1, 2, 3, 255, 239]);
  });
});

describe("hourLabel", () => {
  it("formats hours as times", () => {
    expect(hourLabel(8)).toBe("08:00");
    expect(hourLabel(21)).toBe("21:00");
  });
});
