const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** Compact "comes back in" label for a due time, e.g. "10m", "3d", "2mo". */
export function formatInterval(from: Date, dueIso: string): string {
  const ms = new Date(dueIso).getTime() - from.getTime();
  if (ms < MIN) return "<1m";
  if (ms < HOUR) return `${Math.round(ms / MIN)}m`;
  if (ms < DAY) return `${Math.round(ms / HOUR)}h`;
  const days = ms / DAY;
  if (days < 30) return `${Math.round(days)}d`;
  if (days < 365) return `${Math.round(days / 30)}mo`;
  return `${(days / 365).toFixed(1)}y`;
}
