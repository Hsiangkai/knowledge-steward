import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { api, type AssistantInfo } from "./api.ts";

interface AssistantState {
  /** Display name of the active AI provider, e.g. "Claude". */
  name: string;
  info: AssistantInfo | null;
  reload: () => void;
}

const Ctx = createContext<AssistantState>({ name: "Assistant", info: null, reload: () => {} });

export const useAssistant = () => useContext(Ctx);

/** Loads the active AI provider so labels across the UI use its name. */
export function AssistantProvider({ children }: { children: ReactNode }) {
  const [info, setInfo] = useState<AssistantInfo | null>(null);
  const reload = useCallback(() => {
    api.assistant().then(setInfo, () => {});
  }, []);
  useEffect(reload, [reload]);
  return <Ctx.Provider value={{ name: info?.provider?.name ?? "Assistant", info, reload }}>{children}</Ctx.Provider>;
}
