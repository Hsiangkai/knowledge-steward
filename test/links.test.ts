import { describe, it, expect } from "vitest";
import { noteHref, noteFromUrl, isPlainClick } from "../web/src/links.ts";

describe("noteHref", () => {
  it("addresses a note (or a link target) under the app's base", () => {
    expect(noteHref("/kb/", "Cooking/Bread Basics.md")).toBe("/kb/?note=Cooking%2FBread%20Basics.md");
    expect(noteHref("/", "Bread & Butter")).toBe("/?note=Bread%20%26%20Butter");
  });
});

describe("noteFromUrl", () => {
  it("reads the note back, or null", () => {
    expect(noteFromUrl("?note=Cooking%2FBread%20Basics.md")).toBe("Cooking/Bread Basics.md");
    expect(noteFromUrl("?review=1")).toBeNull();
    expect(noteFromUrl("?note=")).toBeNull();
  });
});

describe("isPlainClick", () => {
  it("leaves new-tab and modified clicks to the browser", () => {
    const click = { button: 0, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false };
    expect(isPlainClick(click)).toBe(true);
    expect(isPlainClick({ ...click, metaKey: true })).toBe(false);
    expect(isPlainClick({ ...click, ctrlKey: true })).toBe(false);
    expect(isPlainClick({ ...click, shiftKey: true })).toBe(false);
    expect(isPlainClick({ ...click, button: 1 })).toBe(false);
  });
});
