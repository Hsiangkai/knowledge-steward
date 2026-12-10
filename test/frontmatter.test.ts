import { describe, it, expect } from "vitest";
import { parseProperties, splitFrontmatter } from "../shared/frontmatter.ts";

describe("splitFrontmatter", () => {
  it("separates YAML frontmatter from body", () => {
    expect(splitFrontmatter("---\ntags: [a]\n---\n# Title\n")).toEqual({
      frontmatter: "tags: [a]",
      body: "# Title\n",
    });
  });

  it("returns whole content as body when there is no frontmatter", () => {
    expect(splitFrontmatter("# Title")).toEqual({ frontmatter: "", body: "# Title" });
  });
});

describe("parseProperties", () => {
  it("reads inline and block list tags plus scalar properties", () => {
    expect(parseProperties("tags: [mlir, compiler]\ncreated: 2026-12-09")).toEqual({
      tags: ["mlir", "compiler"],
      props: [["created", "2026-12-09"]],
    });
    expect(parseProperties("title: X\ntags:\n  - a\n  - \"b c\"\naliases: [y]")).toEqual({
      tags: ["a", "b c"],
      props: [
        ["title", "X"],
        ["aliases", "y"],
      ],
    });
  });

  it("accepts a single tag string and strips leading #", () => {
    expect(parseProperties("tags: #rust").tags).toEqual(["rust"]);
    expect(parseProperties("tags: a, b").tags).toEqual(["a", "b"]);
  });

  it("returns empty for no frontmatter and drops empty tags", () => {
    expect(parseProperties("")).toEqual({ tags: [], props: [] });
    expect(parseProperties("tags: []").tags).toEqual([]);
  });
});
