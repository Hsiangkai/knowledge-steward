import { describe, it, expect } from "vitest";
import { noteTags } from "../shared/tags.ts";

describe("noteTags", () => {
  it("collects frontmatter and inline tags, including nested ones", () => {
    const content = "---\ntags: [mlir, compiler/passes]\n---\n# Title\nText #inline and #nested/tag, plus #mlir again.\n";
    expect(noteTags(content)).toEqual(["mlir", "compiler/passes", "inline", "nested/tag"]);
  });

  it("ignores headings, numbers, mid-word hashes, links and code", () => {
    const content = [
      "# Heading",
      "## Sub #real",
      "Issue #123 and a#b and [x](#anchor) and http://x.com/#frag",
      "`#inline-code`",
      "```",
      "#fenced",
      "```",
    ].join("\n");
    expect(noteTags(content)).toEqual(["real"]);
  });
});
