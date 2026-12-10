import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { generateVAPIDKeys, sendNotification } from "web-push";
import { VaultError } from "./vault.ts";

// Review reminders via Web Push. Keys and device subscriptions are secrets, so they live in a
// private directory outside the vault (and the repo), not in <vault>/.steward.

export interface Subscription {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export interface Notice {
  title: string;
  body: string;
  /** Opened when the notification is clicked. */
  url: string;
}

export type Sender = (sub: Subscription, payload: string, vapid: { subject: string; publicKey: string; privateKey: string }) => Promise<unknown>;

const webPushSender: Sender = (sub, payload, vapid) => sendNotification(sub, payload, { vapidDetails: vapid, TTL: 12 * 3600 });

/** YYYY-MM-DD in the server's local time zone. */
const localDay = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** Remind at most once a day, at or after `hour` (server local time; -1 = off), when cards are due. */
export function shouldRemind(now: Date, hour: number, lastSent: string | undefined, due: number): boolean {
  return hour >= 0 && now.getHours() >= hour && lastSent !== localDay(now) && due > 0;
}

export class PushStore {
  private subject: string;
  private sender: Sender;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private dir: string, opts: { subject: string; sender?: Sender }) {
    this.subject = opts.subject;
    this.sender = opts.sender ?? webPushSender;
  }

  private async read<T>(name: string, fallback: T): Promise<T> {
    try {
      return JSON.parse(await readFile(join(this.dir, name), "utf8")) as T;
    } catch (e: any) {
      if (e.code === "ENOENT") return fallback;
      throw e;
    }
  }

  private async write(name: string, data: unknown): Promise<void> {
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const path = join(this.dir, name);
    await writeFile(`${path}.tmp`, JSON.stringify(data, null, 2) + "\n", { mode: 0o600 });
    await chmod(`${path}.tmp`, 0o600);
    await rename(`${path}.tmp`, path);
  }

  /** Run read-modify-write steps one at a time. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => undefined);
    return run;
  }

  private vapid(): Promise<{ publicKey: string; privateKey: string }> {
    return this.serial(async () => {
      const saved = await this.read<{ publicKey: string; privateKey: string } | null>("vapid.json", null);
      if (saved) return saved;
      const keys = generateVAPIDKeys();
      await this.write("vapid.json", keys);
      return keys;
    });
  }

  async publicKey(): Promise<string> {
    return (await this.vapid()).publicKey;
  }

  private subscriptions(): Promise<Subscription[]> {
    return this.read<Subscription[]>("subscriptions.json", []);
  }

  async devices(): Promise<number> {
    return (await this.subscriptions()).length;
  }

  /** Add (or refresh) a device; returns the number of devices. */
  subscribe(sub: Subscription): Promise<number> {
    const ok =
      typeof sub?.endpoint === "string" &&
      /^https:\/\/[^\s]+$/.test(sub.endpoint) &&
      sub.endpoint.length < 2048 &&
      typeof sub.keys?.p256dh === "string" &&
      typeof sub.keys?.auth === "string" &&
      sub.keys.p256dh.length < 256 &&
      sub.keys.auth.length < 256;
    if (!ok) return Promise.reject(new VaultError("Invalid push subscription"));
    const clean = { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } };
    return this.serial(async () => {
      const subs = (await this.subscriptions()).filter((s) => s.endpoint !== clean.endpoint);
      subs.push(clean);
      await this.write("subscriptions.json", subs);
      return subs.length;
    });
  }

  unsubscribe(endpoint: string): Promise<number> {
    return this.serial(async () => {
      const subs = (await this.subscriptions()).filter((s) => s.endpoint !== endpoint);
      await this.write("subscriptions.json", subs);
      return subs.length;
    });
  }

  /** Notify every device; devices the push service reports as gone are forgotten. */
  async send(notice: Notice): Promise<{ sent: number; removed: number }> {
    const vapid = { subject: this.subject, ...(await this.vapid()) };
    const payload = JSON.stringify(notice);
    const expired: string[] = [];
    let sent = 0;
    for (const sub of await this.subscriptions()) {
      try {
        await this.sender(sub, payload, vapid);
        sent++;
      } catch (e: any) {
        if (e?.statusCode === 404 || e?.statusCode === 410) expired.push(sub.endpoint);
        else console.error(`push to ${new URL(sub.endpoint).host} failed:`, e?.statusCode ?? e?.message ?? e);
      }
    }
    for (const endpoint of expired) await this.unsubscribe(endpoint);
    return { sent, removed: expired.length };
  }

  lastReminder(): Promise<string | undefined> {
    return this.read<{ lastReminder?: string }>("state.json", {}).then((s) => s.lastReminder);
  }

  async markReminded(now: Date): Promise<void> {
    await this.write("state.json", { lastReminder: localDay(now) });
  }
}

export interface ReminderDeps {
  push: PushStore;
  reminderHour: () => Promise<number>;
  dueCount: () => Promise<number>;
  /** The app's URL path (ends with "/"); the reminder opens the review there. */
  appUrl: string;
}

/** Send today's review reminder if it's time. Returns whether one was sent. */
export async function remindIfDue(deps: ReminderDeps, now = new Date()): Promise<boolean> {
  const hour = await deps.reminderHour();
  if (hour < 0 || !(await deps.push.devices())) return false;
  const due = await deps.dueCount();
  if (!shouldRemind(now, hour, await deps.push.lastReminder(), due)) return false;
  await deps.push.send({
    title: "Time to review",
    body: `${due} ${due === 1 ? "card is" : "cards are"} due today.`,
    url: `${deps.appUrl}?review=1`,
  });
  await deps.push.markReminded(now);
  return true;
}
