import { useEffect, useRef, useState } from "react";
import { api, streamClaude, type AssistantEvent, type Mode } from "./api.ts";
import { renderMarkdown } from "./markdown.ts";
import { Prose } from "./Prose.tsx";
import { composeAnswerNote, finalAnswer, noteTitle, suggestTitle } from "./notes.ts";
import { Icon, type IconName } from "./icons.tsx";
import { useUI } from "./ui.tsx";
import { useAssistant } from "./assistant.tsx";

interface Props {
  category: string;
  /** All category paths, for choosing where to save an answer. */
  folders: string[];
  /** Example prompts per mode, built from the vault. */
  suggestions: Record<Mode, string[]>;
  notePath: string | null;
  mode: Mode;
  onModeChange: (m: Mode) => void;
  /** Called when Claude wrote files; `opened` asks the app to open the first one. */
  onChanged: (files: string[], opened: boolean) => void;
  onOpenNote: (path: string) => void;
  onClose: () => void;
}

/** Claude output in arrival order, so tool calls appear between the text they separate. */
type Part = { kind: "text"; text: string } | { kind: "tool"; name: string; detail: string };

/** A file attached to the next message: uploaded into the vault as soon as it's added. */
interface PendingFile {
  id: number;
  name: string;
  size: number;
  path?: string;
  preview?: string;
  uploading: boolean;
}

const ACCEPT = ".png,.jpg,.jpeg,.gif,.webp,.avif,.svg,.bmp,.pdf,.txt,.md,.csv,.json";
const ALLOWED = new Set(ACCEPT.split(",").map((e) => e.slice(1)));
const MAX_FILES = 5;
const MAX_BYTES = 20 * 1024 * 1024;
const isImage = (name: string) => /\.(png|jpe?g|gif|webp|avif|svg|bmp)$/i.test(name);
const fileSize = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

interface Turn {
  role: "user" | "claude";
  mode: Mode;
  /** User turns: what was typed. Claude turns: the prompt it answered. */
  text: string;
  parts: Part[];
  commit?: string;
  changed?: string[];
  error?: string;
  /** Path of the note this answer was saved as. */
  saved?: string;
  /** Files attached to a user message (vault paths). */
  files?: string[];
  /** The run's changes were undone. */
  undone?: boolean;
}

function appendText(parts: Part[], text: string): Part[] {
  const last = parts[parts.length - 1];
  if (last?.kind === "text") return [...parts.slice(0, -1), { kind: "text", text: last.text + text }];
  return [...parts, { kind: "text", text: text.trimStart() }];
}

const MODES: { id: Mode; label: string }[] = [
  { id: "ask", label: "Ask" },
  { id: "create", label: "New note" },
  { id: "expand", label: "Expand" },
];

const TOOL_ICON: Record<string, IconName> = {
  Read: "eye",
  Grep: "search",
  Glob: "search",
  Write: "edit",
  Edit: "edit",
  WebFetch: "globe",
  WebSearch: "globe",
};

const isTouch = () => window.matchMedia("(pointer: coarse)").matches;

export function ClaudePanel({ category, folders, suggestions, notePath, mode, onModeChange, onChanged, onOpenNote, onClose }: Props) {
  const ui = useUI();
  const { name } = useAssistant();
  const [input, setInput] = useState("");
  const [turns, setTurns] = useState<Turn[]>([]);
  const [sessionId, setSessionId] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  const turnsRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  // Follow streaming output unless the user has scrolled up to read.
  useEffect(() => {
    const el = turnsRef.current;
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 160) el.scrollTop = el.scrollHeight;
  }, [turns]);

  // Auto-grow the composer.
  useEffect(() => {
    const el = inputRef.current;
    if (!el || !el.offsetParent) return; // hidden pane: measuring would collapse it
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [input]);

  const context =
    mode === "create"
      ? `New note in ${category || "library root"}`
      : mode === "expand"
        ? notePath
          ? `Expanding ${noteTitle(notePath)}`
          : "Open a note to expand it"
        : notePath
          ? `Reading ${noteTitle(notePath)}`
          : "Whole library";

  const placeholder = {
    ask: "Ask anything about your notes...",
    create: "What should the new note cover?",
    expand: notePath ? "Optional: what to focus on" : "Open a note first",
  }[mode];

  const [files, setFiles] = useState<PendingFile[]>([]);
  const [dragging, setDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const nextFileId = useRef(0);
  const uploading = files.some((f) => f.uploading);
  const ready = files.filter((f) => f.path).map((f) => f.path!);

  const filesRef = useRef(files);
  filesRef.current = files;

  const addFiles = (list: FileList | File[]) => {
    let count = filesRef.current.length;
    for (const file of [...list]) {
      const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
      if (!ALLOWED.has(ext)) {
        ui.toast(`Can't attach ${file.name}: use images, PDFs or text files.`, "error");
        continue;
      }
      if (file.size > MAX_BYTES) {
        ui.toast(`${file.name} is larger than 20 MB.`, "error");
        continue;
      }
      if (count >= MAX_FILES) {
        ui.toast(`Attach at most ${MAX_FILES} files per message.`, "error");
        break;
      }
      count++;
      const id = nextFileId.current++;
      const preview = isImage(file.name) ? URL.createObjectURL(file) : undefined;
      setFiles((fs) => [...fs, { id, name: file.name, size: file.size, preview, uploading: true }]);
      api.uploadAttachment(file).then(
        (r) => setFiles((cur) => cur.map((f) => (f.id === id ? { ...f, path: r.path, uploading: false } : f))),
        (e) => {
          ui.toast(e.message, "error");
          if (preview) URL.revokeObjectURL(preview);
          setFiles((cur) => cur.filter((f) => f.id !== id));
        },
      );
    }
  };

  const removeFile = (f: PendingFile) => {
    if (f.preview) URL.revokeObjectURL(f.preview);
    setFiles((fs) => fs.filter((x) => x.id !== f.id));
    if (f.path) api.deleteAttachment(f.path).catch(() => {});
  };

  const canSend = !busy && !uploading && (mode === "expand" ? !!notePath : !!input.trim() || ready.length > 0);

  const updateLast = (fn: (t: Turn) => Turn) => setTurns((ts) => [...ts.slice(0, -1), fn(ts[ts.length - 1])]);

  const send = async (text = input) => {
    const attachments = ready;
    const prompt = text.trim() || (attachments.length ? "Look at the attached file(s) and summarize what they contain." : "");
    if (busy || uploading || (mode === "expand" ? !notePath : !prompt)) return;
    const label = mode === "ask" ? prompt : `${MODES.find((m) => m.id === mode)!.label}: ${prompt || noteTitle(notePath!)}`;
    setTurns((ts) => [
      ...ts,
      { role: "user", mode, text: label, parts: [], files: attachments },
      { role: "claude", mode, text: prompt, parts: [] },
    ]);
    setInput("");
    files.forEach((f) => f.preview && URL.revokeObjectURL(f.preview));
    setFiles([]);
    setBusy(true);
    const ac = new AbortController();
    abortRef.current = ac;
    const sentMode = mode;
    const onEvent = (e: AssistantEvent) => {
      if (e.type === "session") setSessionId(e.sessionId);
      else if (e.type === "text") updateLast((t) => ({ ...t, parts: appendText(t.parts, e.text) }));
      else if (e.type === "tool") updateLast((t) => ({ ...t, parts: [...t.parts, { kind: "tool", name: e.name, detail: e.detail }] }));
      else if (e.type === "commit") updateLast((t) => ({ ...t, commit: e.hash }));
      else if (e.type === "error") updateLast((t) => ({ ...t, error: e.message }));
      else if (e.type === "done") {
        if (e.sessionId) setSessionId(e.sessionId);
        if (e.changedFiles.length) {
          updateLast((t) => ({ ...t, changed: e.changedFiles }));
          onChanged(e.changedFiles, sentMode === "create");
        }
      }
    };
    try {
      await streamClaude(
        { mode, prompt, notePath: notePath ?? undefined, category: category || undefined, sessionId, attachments },
        onEvent,
        ac.signal,
      );
    } catch (e: any) {
      if (e.name !== "AbortError") updateLast((t) => ({ ...t, error: e.message }));
    } finally {
      setBusy(false);
      abortRef.current = null;
    }
  };

  const saveAnswer = async (index: number) => {
    const turn = turns[index];
    const values = await ui.form({
      title: "Save answer as note",
      confirm: "Save",
      fields: [
        { name: "title", label: "Title", initial: suggestTitle(turn.text) },
        {
          name: "category",
          label: "Category",
          initial: category,
          options: [["", "Library root"], ...folders.map((f): [string, string] => [f, f])],
        },
      ],
    });
    if (!values) return;
    const content = composeAnswerNote({
      question: turn.text,
      answer: finalAnswer(turn.parts),
      category: values.category,
      date: new Date().toISOString().slice(0, 10),
    });
    const path = `${values.category ? `${values.category}/` : ""}${values.title}.md`;
    try {
      const { path: saved } = await api.create(path, content);
      setTurns((ts) => ts.map((t, i) => (i === index ? { ...t, saved } : t)));
      ui.toast(`Saved "${values.title}"`);
      onOpenNote(saved);
    } catch (e: any) {
      ui.toast(e.message, "error");
    }
  };

  const undoRun = async (index: number) => {
    const turn = turns[index];
    if (!turn.commit) return;
    const files = turn.changed ?? [];
    const ok = await ui.confirm({
      title: "Undo these changes?",
      body: `${files.length === 1 ? files[0] : `${files.length} files`} go back to how they were before this run. Notes it created are removed. The undo is saved as a new version.`,
      confirm: "Undo",
      danger: true,
    });
    if (!ok) return;
    try {
      const r = await api.undo(turn.commit);
      setTurns((ts) => ts.map((t, i) => (i === index ? { ...t, undone: true } : t)));
      onChanged(r.files, false);
      ui.toast("Changes undone");
    } catch (e: any) {
      ui.toast(e.message, "error");
    }
  };

  const reset = () => {
    abortRef.current?.abort();
    setTurns([]);
    setSessionId(undefined);
  };

  return (
    <aside
      className={`pane claude ${dragging ? "dragging" : ""}`}
      aria-label={name}
      onDragOver={(e) => {
        if (![...e.dataTransfer.types].includes("Files")) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => e.currentTarget === e.target && setDragging(false)}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        setDragging(false);
        addFiles(e.dataTransfer.files);
      }}
    >
      <header className="claude-head">
        <div className="claude-title">
          <Icon name="spark" />
          <span>{name}</span>
        </div>
        <div className="claude-head-actions">
          {turns.length > 0 && (
            <button className="btn ghost sm" onClick={reset}>
              New chat
            </button>
          )}
          <button className="icon-btn only-wide" aria-label={`Close ${name} panel`} onClick={onClose}>
            <Icon name="close" />
          </button>
        </div>
      </header>

      <div className="turns" ref={turnsRef}>
        {turns.length === 0 && (
          <div className="claude-empty">
            <p className="claude-empty-title">
              {mode === "ask" ? "Ask your library" : mode === "create" ? "Draft a new note" : "Deepen this note"}
            </p>
            <p className="muted">
              {mode === "ask"
                ? `${name} searches your notes (and the web when needed) and cites what it finds.`
                : mode === "create"
                  ? `${name} researches the topic and writes a linked note into ${category || "the library root"}.`
                  : `${name} adds explanations, examples and links to the open note, in place.`}
            </p>
            <div className="suggestions">
              {suggestions[mode].map((s) => (
                <button key={s} className="chip" disabled={mode === "expand" && !notePath} onClick={() => send(s)}>
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}

        {turns.map((t, i) =>
          t.role === "user" ? (
            <div key={i} className="msg user">
              {t.files && t.files.length > 0 && (
                <div className="msg-files">
                  {t.files.map((f) =>
                    isImage(f) ? (
                      <img key={f} src={api.attachmentUrl(f)} alt={f.split("/").pop()} />
                    ) : (
                      <span key={f} className="msg-file">
                        <Icon name="file" size={14} /> {f.split("/").pop()}
                      </span>
                    ),
                  )}
                </div>
              )}
              {t.text}
            </div>
          ) : (
            <div key={i} className="msg claude">
              {t.parts.map((part, j) =>
                part.kind === "tool" ? (
                  <div key={j} className="step">
                    <Icon name={TOOL_ICON[part.name] ?? "spark"} size={14} />
                    <span className="step-name">{part.name}</span>
                    <span className="step-detail">{part.detail}</span>
                  </div>
                ) : (
                  <Prose
                    key={j}
                    className="prose small"
                    html={renderMarkdown(part.text)}
                    diagrams={!(busy && i === turns.length - 1)}
                  />
                ),
              )}
              {busy && i === turns.length - 1 && (
                <div className="thinking" aria-label={`${name} is working`}>
                  <span />
                  <span />
                  <span />
                </div>
              )}
              {t.changed && (
                <div className="changed">
                  {t.changed.map((f) => (
                    <button key={f} className="chip file" onClick={() => onOpenNote(f)}>
                      <Icon name="note" size={14} /> {noteTitle(f)}
                    </button>
                  ))}
                  {t.commit && (
                    <span className="commit" title="Saved as a version in the vault's history">
                      <Icon name="commit" size={14} /> {t.commit}
                    </span>
                  )}
                  {t.commit &&
                    (t.undone ? (
                      <span className="undone">Undone</span>
                    ) : (
                      <button className="chip file undo" onClick={() => undoRun(i)}>
                        <Icon name="undo" size={14} /> Undo
                      </button>
                    ))}
                </div>
              )}
              {t.error && <div className="msg-error">{t.error}</div>}
              {t.mode === "ask" && !(busy && i === turns.length - 1) && finalAnswer(t.parts) && (
                <div className="answer-actions">
                  {t.saved ? (
                    <button className="chip file saved" onClick={() => onOpenNote(t.saved!)}>
                      <Icon name="check" size={14} /> Saved as {noteTitle(t.saved)}
                    </button>
                  ) : (
                    <button className="chip file save" onClick={() => saveAnswer(i)}>
                      <Icon name="plus" size={14} /> Save as note
                    </button>
                  )}
                </div>
              )}
            </div>
          ),
        )}
      </div>

      <div className="composer">
        <div className="segmented" role="tablist" aria-label="Mode">
          {MODES.map((m) => (
            <button key={m.id} role="tab" aria-selected={m.id === mode} className={m.id === mode ? "on" : ""} onClick={() => onModeChange(m.id)}>
              {m.label}
            </button>
          ))}
        </div>
        <div className="context">{context}</div>
        {files.length > 0 && (
          <div className="attachments" aria-label="Attached files">
            {files.map((f) => (
              <span key={f.id} className={`attachment ${f.uploading ? "uploading" : ""}`}>
                {f.preview ? <img src={f.preview} alt="" /> : <Icon name="file" size={16} />}
                <span className="attachment-name">{f.name}</span>
                <span className="attachment-size">{f.uploading ? "Uploading…" : fileSize(f.size)}</span>
                <button aria-label={`Remove ${f.name}`} onClick={() => removeFile(f)}>
                  <Icon name="close" size={14} />
                </button>
              </span>
            ))}
          </div>
        )}
        <div className="input-wrap">
          <button className="attach" aria-label="Attach files" title="Attach images, PDFs or text files" onClick={() => fileInputRef.current?.click()}>
            <Icon name="paperclip" />
          </button>
          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept={ACCEPT}
            hidden
            onChange={(e) => {
              if (e.target.files) addFiles(e.target.files);
              e.target.value = "";
            }}
          />
          <textarea
            ref={inputRef}
            rows={1}
            value={input}
            placeholder={placeholder}
            onChange={(e) => setInput(e.target.value)}
            onPaste={(e) => {
              if (e.clipboardData.files.length) {
                e.preventDefault();
                addFiles(e.clipboardData.files);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !isTouch()) {
                e.preventDefault();
                send();
              }
            }}
          />
          {busy ? (
            <button className="send stop" aria-label="Stop" onClick={() => abortRef.current?.abort()}>
              <Icon name="stop" />
            </button>
          ) : (
            <button className="send" aria-label="Send" onClick={() => send()} disabled={!canSend}>
              <Icon name="send" />
            </button>
          )}
        </div>
      </div>
    </aside>
  );
}
