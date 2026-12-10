import type { AssistantInfo } from "./api.ts";

/**
 * Display names for the active assistant: `name` includes the chosen model ("Claude Haiku"), `short`
 * is just the provider ("Claude") for tight spaces. The provider's default model adds nothing.
 */
export function assistantLabel(info: AssistantInfo | null): { name: string; short: string } {
  const provider = info?.provider;
  if (!provider) return { name: "Assistant", short: "Assistant" };
  if (!info.model) return { name: provider.name, short: provider.name };
  const model = info.providers.find((p) => p.id === provider.id)?.models.find((m) => m.id === info.model);
  return { name: `${provider.name} ${model?.label ?? info.model}`, short: provider.name };
}
