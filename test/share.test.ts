import { describe, it, expect } from "vitest";
import { sharePrompt } from "../web/src/share.ts";

describe("sharePrompt", () => {
  it("asks for a note from the shared title, text and link", () => {
    expect(sharePrompt({ title: "A page", text: "Worth keeping", url: "https://example.com/p", attachments: [] })).toBe(
      "Make a note from this shared page:\nTitle: A page\nWorth keeping\nLink: https://example.com/p",
    );
  });

  it("drops text that just repeats the link, and handles files only", () => {
    expect(sharePrompt({ text: "https://example.com/p", url: "https://example.com/p", attachments: [] })).toBe(
      "Make a note from this shared page:\nLink: https://example.com/p",
    );
    expect(sharePrompt({ attachments: ["attachments/a.png"] })).toBe("Make a note from the shared file.");
    expect(sharePrompt({ attachments: ["a", "b"] })).toBe("Make a note from the shared files.");
  });
});
