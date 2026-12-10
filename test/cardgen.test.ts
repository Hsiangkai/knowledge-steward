import { describe, it, expect } from "vitest";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildCardsArgs, buildCardsPrompt, createCardGenerator, parseCardsResult } from "../server/cardgen.ts";

describe("buildCardsPrompt", () => {
  it("includes the note path, content and existing card fronts to avoid", () => {
    const p = buildCardsPrompt({ notePath: "mlir/Regions.md", content: "Regions hold blocks.", existing: ["What is a region?"] });
    expect(p).toContain("mlir/Regions.md");
    expect(p).toContain("Regions hold blocks.");
    expect(p).toContain("- What is a region?");
  });

  it("omits the existing-cards section when there are none", () => {
    expect(buildCardsPrompt({ notePath: "a.md", content: "x", existing: [] })).not.toContain("already has");
  });
});

describe("buildCardsArgs", () => {
  it("runs without tools, with a JSON schema and no session persistence", () => {
    const args = buildCardsArgs("prompt", "sonnet");
    expect(args.slice(0, 2)).toEqual(["-p", "prompt"]);
    expect(args[args.indexOf("--tools") + 1]).toBe("");
    expect(args[args.indexOf("--output-format") + 1]).toBe("json");
    expect(JSON.parse(args[args.indexOf("--json-schema") + 1]).required).toEqual(["cards"]);
    expect(args).toContain("--no-session-persistence");
    expect(args).toContain("--strict-mcp-config");
    expect(args[args.indexOf("--model") + 1]).toBe("sonnet");
  });
});

describe("parseCardsResult", () => {
  it("reads structured_output cards, trimming and dropping empty ones", () => {
    const out = JSON.stringify({
      is_error: false,
      result: "ignored",
      structured_output: { cards: [{ front: " Q1 ", back: " A1 " }, { front: "", back: "x" }] },
    });
    expect(parseCardsResult(out)).toEqual([{ front: "Q1", back: "A1" }]);
  });

  it("falls back to JSON in the result text, including fenced JSON", () => {
    expect(parseCardsResult(JSON.stringify({ is_error: false, result: '{"cards":[{"front":"Q","back":"A"}]}' }))).toEqual([
      { front: "Q", back: "A" },
    ]);
    expect(
      parseCardsResult(JSON.stringify({ is_error: false, result: '```json\n{"cards":[{"front":"Q","back":"A"}]}\n```' })),
    ).toEqual([{ front: "Q", back: "A" }]);
  });

  it("throws the CLI's error message on failure and on unparseable output", () => {
    expect(() => parseCardsResult(JSON.stringify({ is_error: true, result: "Invalid API key" }))).toThrow("Invalid API key");
    expect(() => parseCardsResult("not json")).toThrow();
    expect(() => parseCardsResult(JSON.stringify({ is_error: false, result: "sorry" }))).toThrow(/no cards/i);
  });
});

describe("createCardGenerator", () => {
  it("runs the CLI in the vault and returns parsed cards", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ks-gen-"));
    const bin = join(dir, "fake-claude");
    await writeFile(
      bin,
      `#!/bin/sh\necho '{"is_error":false,"structured_output":{"cards":[{"front":"Q '"$CLAUDE_CODE_OAUTH_TOKEN"'","back":"A"}]}}'\n`,
      { mode: 0o755 },
    );
    const generate = createCardGenerator(dir, { bin, env: { CLAUDE_CODE_OAUTH_TOKEN: "tok" } });
    const cards = await generate({ notePath: "a.md", content: "x", existing: [] }, new AbortController().signal);
    expect(cards).toEqual([{ front: "Q tok", back: "A" }]);
    await rm(dir, { recursive: true, force: true });
  });

  it("rejects with stderr when the CLI fails without output", async () => {
    const dir = await mkdtemp(join(tmpdir(), "ks-gen-"));
    const bin = join(dir, "fake-claude");
    await writeFile(bin, `#!/bin/sh\necho 'boom' >&2\nexit 2\n`, { mode: 0o755 });
    const generate = createCardGenerator(dir, { bin });
    await expect(generate({ notePath: "a.md", content: "x", existing: [] }, new AbortController().signal)).rejects.toThrow("boom");
    await rm(dir, { recursive: true, force: true });
  });
});
