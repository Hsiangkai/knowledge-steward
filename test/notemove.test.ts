import { describe, it, expect } from "vitest";
import { movedNotePath } from "../web/src/notes.ts";

describe("movedNotePath", () => {
  it("joins the location and the new name, adding .md", () => {
    expect(movedNotePath("Cooking", "Sourdough")).toBe("Cooking/Sourdough.md");
    expect(movedNotePath("", " Inbox ")).toBe("Inbox.md");
    expect(movedNotePath("a/b", "Notes.md")).toBe("a/b/Notes.md");
  });
});
