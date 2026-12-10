import { useEffect, useState } from "react";
import { api, type Settings as SettingsData } from "./api.ts";
import { Icon } from "./icons.tsx";
import { useUI } from "./ui.tsx";
import { useAssistant } from "./assistant.tsx";

interface Props {
  /** Called after saving, so due counts and the assistant name can refresh. */
  onSaved: () => void;
}

type LimitKey = "dailyCardLimit" | "newCardsPerDay";

const FIELDS: { key: LimitKey; label: string; help: string; step: number }[] = [
  {
    key: "dailyCardLimit",
    label: "Cards per day",
    help: "The most different cards to study in one day, new and review together. Cards you already studied today (like ones you marked Again) don't count twice.",
    step: 10,
  },
  {
    key: "newCardsPerDay",
    label: "New cards per day",
    help: "The most never-seen cards to introduce in one day, so a big batch of generated cards is spread over several days.",
    step: 5,
  },
];

const MAX = 9999;
const clamp = (n: number) => Math.min(MAX, Math.max(0, Math.round(n)));

export function Settings({ onSaved }: Props) {
  const ui = useUI();
  const [saved, setSaved] = useState<SettingsData | null>(null);

  useEffect(() => {
    api.settings().then(setSaved, (e) => ui.toast(e.message, "error"));
  }, []);

  if (!saved) {
    return (
      <div className="page settings">
        <div className="skeleton title" />
      </div>
    );
  }

  return (
    <div className="page settings">
      <h1 className="display settings-title">Settings</h1>
      <AssistantSection saved={saved} onSaved={(s) => (setSaved(s), onSaved())} />
      <ReviewSection saved={saved} onSaved={(s) => (setSaved(s), onSaved())} />
    </div>
  );
}

function AssistantSection({ saved, onSaved }: { saved: SettingsData; onSaved: (s: SettingsData) => void }) {
  const ui = useUI();
  const { info } = useAssistant();
  const [provider, setProvider] = useState(saved.aiProvider);
  const [model, setModel] = useState(saved.aiModel);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    // The stored provider may be unknown (e.g. renamed); show the one actually in use.
    if (info?.provider && !info.providers.some((p) => p.id === provider)) setProvider(info.provider.id);
  }, [info]);

  if (!info) return null;
  const current = info.providers.find((p) => p.id === provider);
  const changed = provider !== (info.provider?.id ?? saved.aiProvider) || model !== saved.aiModel;

  const save = async () => {
    setSaving(true);
    try {
      onSaved(await api.saveSettings({ aiProvider: provider, aiModel: model }));
      ui.toast("Settings saved");
    } catch (e: any) {
      ui.toast(e.message, "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="settings-group">
      <h2>
        <Icon name="spark" /> AI assistant
      </h2>
      <label className="setting">
        <span className="setting-text">
          <span className="setting-label">Provider</span>
          <span className="setting-help">The AI command-line tool that answers questions, writes notes and generates flashcards.</span>
        </span>
        <select
          className="setting-select"
          value={provider}
          onChange={(e) => {
            setProvider(e.target.value);
            setModel("");
          }}
        >
          {info.providers.map((p) => (
            <option key={p.id} value={p.id} disabled={!p.available}>
              {p.name}
              {p.available ? "" : " (not installed)"}
            </option>
          ))}
        </select>
      </label>
      <label className="setting">
        <span className="setting-text">
          <span className="setting-label">Model</span>
          <span className="setting-help">Larger models answer better but take longer and use more of your plan's limits.</span>
        </span>
        <select className="setting-select" value={model} onChange={(e) => setModel(e.target.value)}>
          {(current?.models ?? []).map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </select>
      </label>
      <div className="settings-actions">
        <button className="btn primary" disabled={!changed || saving || !current?.available} onClick={save}>
          <Icon name="check" size={16} /> Save
        </button>
      </div>
    </section>
  );
}

function ReviewSection({ saved, onSaved }: { saved: SettingsData; onSaved: (s: SettingsData) => void }) {
  const ui = useUI();
  const initial = () => ({ dailyCardLimit: String(saved.dailyCardLimit), newCardsPerDay: String(saved.newCardsPerDay) });
  const [draft, setDraft] = useState<Record<LimitKey, string>>(initial);
  const [saving, setSaving] = useState(false);

  const parsed = { dailyCardLimit: Number(draft.dailyCardLimit), newCardsPerDay: Number(draft.newCardsPerDay) };
  const valid = FIELDS.every((f) => /^\d+$/.test(draft[f.key].trim()) && parsed[f.key] <= MAX);
  const changed = FIELDS.some((f) => parsed[f.key] !== saved[f.key]);
  const set = (key: LimitKey, value: string) => setDraft((d) => ({ ...d, [key]: value }));

  const save = async () => {
    setSaving(true);
    try {
      onSaved(await api.saveSettings(parsed));
      ui.toast("Settings saved");
    } catch (e: any) {
      ui.toast(e.message, "error");
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="settings-group">
      <h2>
        <Icon name="cards" /> Review
      </h2>
      {FIELDS.map((f) => (
        <label key={f.key} className="setting">
          <span className="setting-text">
            <span className="setting-label">{f.label}</span>
            <span className="setting-help">{f.help}</span>
          </span>
          <span className="stepper">
            <button type="button" aria-label={`Decrease ${f.label}`} onClick={() => set(f.key, String(clamp(parsed[f.key] - f.step)))}>
              <Icon name="minus" size={16} />
            </button>
            <input
              inputMode="numeric"
              aria-label={f.label}
              value={draft[f.key]}
              onChange={(e) => set(f.key, e.target.value.replace(/[^\d]/g, ""))}
            />
            <button type="button" aria-label={`Increase ${f.label}`} onClick={() => set(f.key, String(clamp((parsed[f.key] || 0) + f.step)))}>
              <Icon name="plus" size={16} />
            </button>
          </span>
        </label>
      ))}
      {!valid && <p className="setting-error">Use whole numbers from 0 to {MAX}.</p>}
      <div className="settings-actions">
        <button className="btn primary" disabled={!valid || !changed || saving} onClick={save}>
          <Icon name="check" size={16} /> Save
        </button>
        {changed && (
          <button className="btn ghost" onClick={() => setDraft(initial())}>
            Cancel
          </button>
        )}
      </div>
    </section>
  );
}
