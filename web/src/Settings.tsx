import { useEffect, useState } from "react";
import { api, type Settings as SettingsData } from "./api.ts";
import { Icon } from "./icons.tsx";
import { useUI } from "./ui.tsx";
import { useAssistant } from "./assistant.tsx";
import { deviceSubscribed, hourLabel, needsInstall, pushSupported, subscribeDevice, unsubscribeDevice } from "./push.ts";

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
      <RemindersSection saved={saved} onSaved={(s) => (setSaved(s), onSaved())} />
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
          <span className="setting-help">Claude or Grok. The one you pick answers questions, writes notes and generates flashcards.</span>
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

function RemindersSection({ saved, onSaved }: { saved: SettingsData; onSaved: (s: SettingsData) => void }) {
  const ui = useUI();
  // null: the server has no push support; undefined: still loading.
  const [devices, setDevices] = useState<number | null | undefined>();
  const [here, setHere] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api.push().then(
      (p) => setDevices(p.devices),
      () => setDevices(null),
    );
    deviceSubscribed().then(setHere, () => setHere(false));
  }, []);

  if (devices === null) return null;

  const act = async (action: () => Promise<string | void>) => {
    setBusy(true);
    try {
      const message = await action();
      if (message) ui.toast(message);
    } catch (e: any) {
      ui.toast(e.message, "error");
    } finally {
      setBusy(false);
    }
  };

  const setHour = (hour: number) =>
    act(async () => {
      onSaved(await api.saveSettings({ reminderHour: hour }));
      return hour < 0 ? "Reminders turned off" : `Reminder set for ${hourLabel(hour)}`;
    });

  const toggleDevice = () =>
    act(async () => {
      if (here) {
        await unsubscribeDevice();
        setHere(false);
        setDevices((await api.push()).devices);
        return "This device won't get reminders";
      }
      await subscribeDevice();
      setHere(true);
      setDevices((await api.push()).devices);
      return "This device will get reminders";
    });

  const test = () =>
    act(async () => {
      const r = await api.pushTest();
      return r.sent ? `Sent a test to ${r.sent} ${r.sent === 1 ? "device" : "devices"}` : "No devices to notify";
    });

  const supported = pushSupported();

  return (
    <section className="settings-group">
      <h2>
        <Icon name="cards" /> Reminders
      </h2>
      <label className="setting">
        <span className="setting-text">
          <span className="setting-label">Daily review reminder</span>
          <span className="setting-help">A notification when cards are due, once a day at this time (the server's time zone).</span>
        </span>
        <select
          className="setting-select"
          value={saved.reminderHour}
          disabled={busy}
          onChange={(e) => setHour(Number(e.target.value))}
        >
          <option value={-1}>Off</option>
          {Array.from({ length: 24 }, (_, h) => (
            <option key={h} value={h}>
              {hourLabel(h)}
            </option>
          ))}
        </select>
      </label>
      <div className="setting">
        <span className="setting-text">
          <span className="setting-label">This device</span>
          <span className="setting-help">
            {!supported
              ? needsInstall()
                ? "On iPhone and iPad, add this app to the Home Screen (Share → Add to Home Screen) and open it from there to turn on reminders."
                : "This browser doesn't support notifications from web apps."
              : here
                ? `Gets reminders. ${devices ?? 0} ${devices === 1 ? "device is" : "devices are"} signed up in total.`
                : `Doesn't get reminders${devices ? ` (${devices} other ${devices === 1 ? "device does" : "devices do"})` : ""}.`}
          </span>
        </span>
        {supported && (
          <span className="setting-buttons">
            <button className={`btn ${here ? "ghost" : "primary"} sm`} disabled={busy} onClick={toggleDevice}>
              {here ? "Turn off" : "Turn on"}
            </button>
            {!!devices && (
              <button className="btn soft sm" disabled={busy} onClick={test}>
                Send test
              </button>
            )}
          </span>
        )}
      </div>
    </section>
  );
}
