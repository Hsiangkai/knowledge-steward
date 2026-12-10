import { useEffect, useState } from "react";
import { api, type Version } from "./api.ts";
import { parseDiff, timeAgo } from "./diffview.ts";
import { Icon } from "./icons.tsx";
import { useUI } from "./ui.tsx";

interface Props {
  path: string;
  onClose: () => void;
  /** Called after a version was restored, so the note reloads. */
  onRestored: () => void;
}

/** A note's versions from the vault's git history, with each version's changes and Restore. */
export function History({ path, onClose, onRestored }: Props) {
  const ui = useUI();
  const [data, setData] = useState<{ available: boolean; versions: Version[] } | null>(null);
  const [selected, setSelected] = useState<Version | null>(null);
  const [diff, setDiff] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = () =>
    api.history(path).then(
      (d) => {
        setData(d);
        setSelected((s) => d.versions.find((v) => v.hash === s?.hash) ?? d.versions[0] ?? null);
      },
      (e) => ui.toast(e.message, "error"),
    );

  useEffect(() => {
    load();
  }, [path]);

  useEffect(() => {
    setDiff(null);
    if (selected) api.historyVersion(path, selected.hash).then((v) => setDiff(v.diff), (e) => ui.toast(e.message, "error"));
  }, [selected?.hash]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && !document.querySelector(".sheet") && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const restore = async (v: Version) => {
    const ok = await ui.confirm({
      title: "Restore this version?",
      body: `The note goes back to how it was ${timeAgo(v.date)} ("${v.subject}"). This is saved as a new version, so you can undo it too.`,
      confirm: "Restore",
    });
    if (!ok) return;
    setBusy(true);
    try {
      await api.restoreVersion(path, v.hash);
      ui.toast("Version restored");
      onRestored();
      await load();
    } catch (e: any) {
      ui.toast(e.message, "error");
    } finally {
      setBusy(false);
    }
  };

  const latest = data?.versions[0];

  return (
    <div className="history-scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <section className="history" role="dialog" aria-modal="true" aria-label="Note history">
        <header className="history-head">
          <h2>
            <Icon name="history" /> History
          </h2>
          <button className="icon-btn" aria-label="Close history" onClick={onClose}>
            <Icon name="close" />
          </button>
        </header>

        {!data ? (
          <div className="history-empty muted">Loading…</div>
        ) : !data.available ? (
          <div className="history-empty muted">History needs the vault to be a git repository (run `git init` in it).</div>
        ) : data.versions.length === 0 ? (
          <div className="history-empty muted">No saved versions yet. Versions appear once the note is saved or changed by the assistant.</div>
        ) : (
          <div className="history-body">
            <ol className="versions">
              {data.versions.map((v) => (
                <li key={v.hash}>
                  <button className={`version ${selected?.hash === v.hash ? "on" : ""}`} onClick={() => setSelected(v)}>
                    <span className="version-top">
                      <span className={`who ${v.byAssistant ? "ai" : ""}`}>
                        {v.byAssistant ? <Icon name="spark" size={12} /> : null}
                        {v.byAssistant ? v.subject.split(" ")[0] : v.author}
                      </span>
                      <span className="when" title={new Date(v.date).toLocaleString()}>
                        {timeAgo(v.date)}
                      </span>
                    </span>
                    <span className="version-subject">{v.subject}</span>
                    {v === latest && <span className="version-current">Current</span>}
                  </button>
                </li>
              ))}
            </ol>

            <div className="version-detail">
              {selected && (
                <>
                  <div className="version-actions">
                    <span className="muted small">
                      {selected.short} · {new Date(selected.date).toLocaleString()}
                      {selected.path !== path ? ` · was ${selected.path}` : ""}
                    </span>
                    {selected !== latest && (
                      <button className="btn soft sm" disabled={busy} onClick={() => restore(selected)}>
                        <Icon name="undo" size={14} /> Restore this version
                      </button>
                    )}
                  </div>
                  <p className="muted small">Changes made in this version:</p>
                  {diff === null ? (
                    <div className="muted small">Loading…</div>
                  ) : (
                    <pre className="diff">
                      {parseDiff(diff).map((l, i) => (
                        <div key={i} className={`diff-${l.kind}`}>
                          <span className="diff-mark" aria-hidden="true">
                            {l.kind === "add" ? "+" : l.kind === "del" ? "−" : l.kind === "hunk" ? "" : " "}
                          </span>
                          {l.kind === "hunk" ? "…" : l.text || " "}
                        </div>
                      ))}
                    </pre>
                  )}
                </>
              )}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
