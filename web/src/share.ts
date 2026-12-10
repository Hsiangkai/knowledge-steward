export interface SharedItem {
  title?: string;
  text?: string;
  url?: string;
  attachments: string[];
  skipped?: string[];
}

/** The assistant prompt suggested for something shared to the app (the user can edit it). */
export function sharePrompt(s: SharedItem): string {
  // Some apps put the link in `text` instead of `url`.
  const url = s.url || (/^https?:\/\/\S+$/.test(s.text?.trim() ?? "") ? s.text!.trim() : "");
  const text = s.text?.trim() && s.text.trim() !== url ? s.text.trim() : "";
  const lines = [s.title?.trim() ? `Title: ${s.title.trim()}` : "", text, url ? `Link: ${url}` : ""].filter(Boolean);
  if (lines.length) return `Make a note from this shared page:\n${lines.join("\n")}`;
  return `Make a note from the shared ${s.attachments.length === 1 ? "file" : "files"}.`;
}
