import { describe, it, expect } from "vitest";
import { parseDiff, timeAgo } from "../web/src/diffview.ts";

describe("parseDiff", () => {
  it("keeps hunks and changed lines, dropping git's file headers", () => {
    const diff = [
      "diff --git a/a.md b/a.md",
      "index 123..456 100644",
      "--- a/a.md",
      "+++ b/a.md",
      "@@ -1,2 +1,2 @@",
      " line one",
      "-old line",
      "+new line",
      "\\ No newline at end of file",
    ].join("\n");
    expect(parseDiff(diff)).toEqual([
      { kind: "hunk", text: "@@ -1,2 +1,2 @@" },
      { kind: "same", text: "line one" },
      { kind: "del", text: "old line" },
      { kind: "add", text: "new line" },
    ]);
  });

  it("handles new files and empty diffs", () => {
    expect(parseDiff("diff --git a/n.md b/n.md\nnew file mode 100644\n--- /dev/null\n+++ b/n.md\n@@ -0,0 +1 @@\n+hello")).toEqual([
      { kind: "hunk", text: "@@ -0,0 +1 @@" },
      { kind: "add", text: "hello" },
    ]);
    expect(parseDiff("")).toEqual([]);
  });
});

describe("timeAgo", () => {
  const now = new Date("2026-12-10T12:00:00Z");
  const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();
  it("describes recent times compactly", () => {
    expect(timeAgo(ago(20_000), now)).toBe("just now");
    expect(timeAgo(ago(5 * 60_000), now)).toBe("5 min ago");
    expect(timeAgo(ago(3 * 3600_000), now)).toBe("3 h ago");
    expect(timeAgo(ago(2 * 86400_000), now)).toBe("2 days ago");
    expect(timeAgo(ago(1 * 86400_000), now)).toBe("yesterday");
  });

  it("uses the date for older times", () => {
    expect(timeAgo("2026-10-01T09:00:00Z", now)).toMatch(/2026|Oct|10/);
  });
});
