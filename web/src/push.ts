import { api } from "./api.ts";

// Browser side of review reminders: a service worker (public/sw.js) receives Web Push messages.

/** base64url (as VAPID public keys are written) to bytes. */
export function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const b64 = base64url.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(base64url.length / 4) * 4, "=");
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

export const hourLabel = (h: number) => `${String(h).padStart(2, "0")}:00`;

export const pushSupported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;

/** On iPhone and iPad, web push only works once the app is added to the Home Screen. */
export const needsInstall = () =>
  /iPhone|iPad|iPod/.test(navigator.userAgent) && !window.matchMedia("(display-mode: standalone)").matches;

async function registration(): Promise<ServiceWorkerRegistration> {
  await navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`);
  return navigator.serviceWorker.ready;
}

export async function deviceSubscribed(): Promise<boolean> {
  if (!pushSupported()) return false;
  const reg = await navigator.serviceWorker.getRegistration(import.meta.env.BASE_URL);
  return !!(await reg?.pushManager.getSubscription());
}

/** Ask for permission and register this device for reminders. */
export async function subscribeDevice(): Promise<void> {
  if ((await Notification.requestPermission()) !== "granted") {
    throw new Error("Notifications are blocked for this site. Allow them in the browser's site settings.");
  }
  const { publicKey } = await api.push();
  const reg = await registration();
  let sub: PushSubscription;
  try {
    sub =
      (await reg.pushManager.getSubscription()) ??
      (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) }));
  } catch (e: any) {
    throw new Error(`This browser couldn't sign up for notifications (${e?.message ?? e}).`);
  }
  await api.pushSubscribe(sub.toJSON());
}

export async function unsubscribeDevice(): Promise<void> {
  const reg = await navigator.serviceWorker.getRegistration(import.meta.env.BASE_URL);
  const sub = await reg?.pushManager.getSubscription();
  if (!sub) return;
  await api.pushUnsubscribe(sub.endpoint);
  await sub.unsubscribe();
}
