import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Icon } from "./icons.tsx";
import { SESSION_ENDED } from "./http.ts";

type Toast = { id: number; text: string; kind: "info" | "error" };

export interface Field {
  name: string;
  label?: string;
  placeholder?: string;
  initial?: string;
  /** Renders a select instead of a text input: [value, label] pairs. */
  options?: [string, string][];
}

type DialogSpec =
  | { kind: "form"; title: string; fields: Field[]; confirm?: string; resolve: (v: Record<string, string> | null) => void }
  | { kind: "confirm"; title: string; body?: string; confirm?: string; danger?: boolean; resolve: (v: boolean) => void };

interface UI {
  prompt(o: { title: string; label?: string; placeholder?: string; confirm?: string }): Promise<string | null>;
  form(o: { title: string; fields: Field[]; confirm?: string }): Promise<Record<string, string> | null>;
  confirm(o: { title: string; body?: string; confirm?: string; danger?: boolean }): Promise<boolean>;
  toast(text: string, kind?: Toast["kind"]): void;
}

const Ctx = createContext<UI | null>(null);

export const useUI = () => useContext(Ctx)!;

export function UIProvider({ children }: { children: ReactNode }) {
  const [dialog, setDialog] = useState<DialogSpec | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const nextId = useRef(0);

  const toast = useCallback((text: string, kind: Toast["kind"] = "info") => {
    if (text === SESSION_ENDED) return; // the session banner already says this, with a Log in button
    const id = nextId.current++;
    setToasts((ts) => [...ts, { id, text, kind }]);
    setTimeout(() => setToasts((ts) => ts.filter((t) => t.id !== id)), kind === "error" ? 7000 : 3500);
  }, []);

  const ui = useRef<UI>({
    form: (o) => new Promise((resolve) => setDialog({ kind: "form", ...o, resolve })),
    prompt: ({ label, placeholder, ...o }) =>
      new Promise((resolve) =>
        setDialog({
          kind: "form",
          ...o,
          fields: [{ name: "value", label, placeholder }],
          resolve: (v) => resolve(v?.value ?? null),
        }),
      ),
    confirm: (o) => new Promise((resolve) => setDialog({ kind: "confirm", ...o, resolve })),
    toast,
  }).current;

  return (
    <Ctx.Provider value={ui}>
      {children}
      {dialog && <Dialog spec={dialog} onClose={() => setDialog(null)} />}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`} onClick={() => setToasts((ts) => ts.filter((x) => x.id !== t.id))}>
            {t.text}
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}

function Dialog({ spec, onClose }: { spec: DialogSpec; onClose: () => void }) {
  const [values, setValues] = useState<Record<string, string>>(() =>
    spec.kind === "form" ? Object.fromEntries(spec.fields.map((f) => [f.name, f.initial ?? f.options?.[0]?.[0] ?? ""])) : {},
  );
  const firstRef = useRef<HTMLInputElement>(null);
  // Text fields are required; selects always have a value.
  const valid = spec.kind !== "form" || spec.fields.every((f) => f.options || values[f.name]?.trim());

  const finish = (ok: boolean) => {
    if (spec.kind === "form") {
      spec.resolve(ok && valid ? Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v.trim()])) : null);
    } else spec.resolve(ok);
    onClose();
  };

  useEffect(() => {
    firstRef.current?.focus();
    firstRef.current?.select();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && finish(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const firstTextField = spec.kind === "form" ? spec.fields.find((f) => !f.options)?.name : undefined;

  return (
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && finish(false)}>
      <form
        className="sheet"
        role="dialog"
        aria-modal="true"
        aria-label={spec.title}
        onSubmit={(e) => {
          e.preventDefault();
          finish(true);
        }}
      >
        <div className="sheet-head">
          <h2>{spec.title}</h2>
          <button type="button" className="icon-btn" aria-label="Close" onClick={() => finish(false)}>
            <Icon name="close" />
          </button>
        </div>
        {spec.kind === "form" ? (
          spec.fields.map((f) => {
            const set = (v: string) => setValues((vs) => ({ ...vs, [f.name]: v }));
            return (
              <label key={f.name} className="field">
                {f.label && <span>{f.label}</span>}
                {f.options ? (
                  <select value={values[f.name]} onChange={(e) => set(e.target.value)}>
                    {f.options.map(([v, l]) => (
                      <option key={v} value={v}>
                        {l}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input ref={f.name === firstTextField ? firstRef : undefined} value={values[f.name]} placeholder={f.placeholder} onChange={(e) => set(e.target.value)} />
                )}
              </label>
            );
          })
        ) : (
          spec.body && <p className="sheet-body">{spec.body}</p>
        )}
        <div className="sheet-actions">
          <button type="button" className="btn ghost" onClick={() => finish(false)}>
            Cancel
          </button>
          <button
            type="submit"
            className={`btn ${spec.kind === "confirm" && spec.danger ? "danger" : "primary"}`}
            disabled={!valid}
          >
            {spec.confirm ?? "OK"}
          </button>
        </div>
      </form>
    </div>
  );
}
