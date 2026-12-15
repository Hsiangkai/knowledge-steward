// Notes have real addresses (?note=<path or link target>), so links can be opened in a new tab,
// copied or bookmarked, and the browser's Back and Forward buttons move between notes.

export const noteHref = (base: string, target: string) => `${base}?note=${encodeURIComponent(target)}`;

export function noteFromUrl(search: string): string | null {
  return new URLSearchParams(search).get("note") || null;
}

/** A plain left click the app should handle itself; anything else (new tab, window, download) is the browser's. */
export const isPlainClick = (e: { button: number; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean }) =>
  e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
