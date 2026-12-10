import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { api, type AssistantInfo } from "./api.ts";
import { assistantLabel } from "./assistantLabel.ts";

interface AssistantState {
  /** Display name of the active assistant including a chosen model, e.g. "Claude Haiku". */
  name: string;
  /** Just the provider name, e.g. "Claude", for tight spaces like the phone tab bar. */
  short: string;
  info: AssistantInfo | null;
  reload: () => void;
}

const Ctx = createContext<AssistantState>({ name: "Assistant", short: "Assistant", info: null, reload: () => {} });

export const useAssistant = () => useContext(Ctx);

/** Loads the active AI provider so labels across the UI use its name. */
export function AssistantProvider({ children }: { children: ReactNode }) {
  const [info, setInfo] = useState<AssistantInfo | null>(null);
  const reload = useCallback(() => {
    api.assistant().then(setInfo, () => {});
  }, []);
  useEffect(reload, [reload]);
  return <Ctx.Provider value={{ ...assistantLabel(info), info, reload }}>{children}</Ctx.Provider>;
}
