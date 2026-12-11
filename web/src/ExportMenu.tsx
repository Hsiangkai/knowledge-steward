import { useEffect, useRef, useState } from "react";
import { Icon } from "./icons.tsx";
import { useUI } from "./ui.tsx";
import { noteTitle } from "./notes.ts";
import { exportFileName, inlineImages, prepareForExport, standaloneHtml } from "./exportNote.ts";

interface Props {
  path: string;
  /** The note file as stored (for Markdown). */
  content: string;
  /** The rendered note, including drawn diagrams (for HTML, PDF and text). */
  getRendered: () => HTMLElement | null;
}

function download(name: string, data: string, type: string) {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

async function dataUrl(url: string): Promise<string | null> {
  const res = await fetch(url, { credentials: "same-origin" });
  if (!res.ok) return null;
  const blob = await res.blob();
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(blob);
  });
}

/** Print a document from a hidden frame, so only the note is printed (the dialog offers "Save as PDF"). */
function printDocument(html: string) {
  const frame = Object.assign(document.createElement("iframe"), { title: "Print preview" });
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden";
  frame.srcdoc = html;
  frame.onload = () => {
    const win = frame.contentWindow!;
    win.addEventListener("afterprint", () => setTimeout(() => frame.remove(), 500));
    setTimeout(() => frame.remove(), 60_000);
    win.focus();
    win.print();
  };
  document.body.append(frame);
}

export function ExportMenu({ path, content, getRendered }: Props) {
  const ui = useUI();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !wrapRef.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);

  const page = async () => {
    const el = getRendered();
    if (!el) throw new Error("The note isn't shown yet");
    return standaloneHtml({ title: noteTitle(path), body: await inlineImages(prepareForExport(el.innerHTML), dataUrl) });
  };

  const run = (action: () => Promise<void> | void) => async () => {
    setOpen(false);
    setBusy(true);
    try {
      await action();
    } catch (e: any) {
      ui.toast(e.message, "error");
    } finally {
      setBusy(false);
    }
  };

  const plainText = () => {
    const el = getRendered()!.cloneNode(true) as HTMLElement;
    el.querySelectorAll(".mermaid-src, svg").forEach((n) => n.remove());
    // innerText needs layout; textContent with block breaks is close enough off-screen.
    el.querySelectorAll("p, li, h1, h2, h3, h4, h5, h6, pre, tr, blockquote, div").forEach((n) => n.append("\n"));
    return `${noteTitle(path)}\n\n${el.textContent!.replace(/\n{3,}/g, "\n\n").trim()}\n`;
  };

  return (
    <div className="export-wrap" ref={wrapRef}>
      <button className="btn soft" aria-haspopup="menu" aria-expanded={open} disabled={busy} onClick={() => setOpen((o) => !o)}>
        <Icon name="download" size={16} /> {busy ? "Exporting…" : "Export"}
      </button>
      {open && (
        <div className="cat-menu export-menu" role="menu" aria-label="Export note">
          <button role="menuitem" onClick={run(async () => printDocument(await page()))}>
            <Icon name="file" size={16} /> PDF (print)
          </button>
          <button role="menuitem" onClick={run(async () => download(exportFileName(path, "html"), await page(), "text/html"))}>
            <Icon name="globe" size={16} /> HTML page
          </button>
          <button role="menuitem" onClick={run(() => download(exportFileName(path, "md"), content, "text/markdown"))}>
            <Icon name="note" size={16} /> Markdown
          </button>
          <button role="menuitem" onClick={run(() => download(exportFileName(path, "txt"), plainText(), "text/plain"))}>
            <Icon name="edit" size={16} /> Plain text
          </button>
        </div>
      )}
    </div>
  );
}
