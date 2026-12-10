import { describe, it, expect } from "vitest";
import { assistantLabel } from "../web/src/assistantLabel.ts";
import type { AssistantInfo } from "../web/src/api.ts";

const info = (model: string): AssistantInfo => ({
  provider: { id: "claude", name: "Claude" },
  model,
  providers: [
    {
      id: "claude",
      name: "Claude",
      available: true,
      models: [
        { id: "", label: "Default" },
        { id: "haiku", label: "Haiku" },
      ],
    },
  ],
});

describe("assistantLabel", () => {
  it("adds the model to the provider name when one is chosen", () => {
    expect(assistantLabel(info("haiku"))).toEqual({ name: "Claude Haiku", short: "Claude" });
  });

  it("uses just the provider name for its default model", () => {
    expect(assistantLabel(info(""))).toEqual({ name: "Claude", short: "Claude" });
  });

  it("falls back to the model id, or a generic name while loading", () => {
    expect(assistantLabel(info("custom-model")).name).toBe("Claude custom-model");
    expect(assistantLabel(null)).toEqual({ name: "Assistant", short: "Assistant" });
  });
});
