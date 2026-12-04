// Web Push, from the page's side.
//
// The server keeps no subscription registry: this module hands it the
// browser's subscription together with each round's end time, and the
// server schedules the push. So the subscription must be *live* whenever
// it is used. That is the point of this file — the first version read a
// copy out of localStorage, so a subscription that had gone stale (the
// VAPID keys were rotated server-side; the browser rotated the
// subscription itself) silently produced nothing, forever, while the UI
// showed alerts as enabled.
//
// Rules:
//   - Before every use, ask the browser for the current subscription.
//   - If it is bound to a different VAPID key than the server advertises,
//     drop it and make a new one.
//   - If the server says the endpoint is gone (HTTP 409), resubscribe once
//     and retry.
//   - Never swallow a failure: every caller gets a result it can show.

import { alertState } from "./device";

export type PushSubscriptionJSON = {
  endpoint: string;
  keys: { p256dh: string; auth: string };
};

export type PushFailure = {
  ok: false;
  /** `unavailable`: no usable subscription/service. `network`: offline. `rejected`: the server said no. */
  reason: "unavailable" | "network" | "rejected";
  detail?: string;
};

export type ScheduleResult =
  | { ok: true; scheduledInMs: number }
  | PushFailure;

export type TestResult = { ok: true } | PushFailure;

export { alertState };

/** Route paths below are relative to this (no trailing slash). */
const API = "/api";
const STORAGE_KEY = "push_subscription";

type ApiReply = { status: number; body: Record<string, unknown> | null };

async function post(path: string, payload: unknown): Promise<ApiReply> {
  try {
    const res = await fetch(`${API}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    return { status: res.status, body: (await res.json().catch(() => null)) as ApiReply["body"] };
  } catch {
    return { status: 0, body: null }; // offline, or the request never landed
  }
}

function failure(reply: ApiReply): PushFailure {
  if (reply.status === 0) return { ok: false, reason: "network", detail: "offline" };
  if (reply.status === 503 || reply.status >= 500) {
    return { ok: false, reason: "unavailable", detail: String(reply.body?.error ?? "service unavailable") };
  }
  return { ok: false, reason: "rejected", detail: String(reply.body?.error ?? `HTTP ${reply.status}`) };
}

function toBase64Url(value: string): string {
  return value.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The VAPID key a subscription is bound to, when the browser will say. */
function boundKey(subscription: PushSubscription): string | undefined {
  const options = subscription.options as
    | (PushSubscriptionOptions & { applicationServerKey?: unknown })
    | undefined;
  // Chrome and Firefox expose a base64 string. Anything else (or nothing)
  // means "unknown" — then only the server can tell, via a 409.
  return typeof options?.applicationServerKey === "string"
    ? toBase64Url(options.applicationServerKey)
    : undefined;
}

async function vapidPublicKey(): Promise<string | null> {
  try {
    const res = await fetch(`${API}/vapidPublicKey`, { cache: "no-store" });
    const key = (await res.json()) as { publicKey?: string };
    return key.publicKey ? toBase64Url(key.publicKey) : null;
  } catch {
    return null;
  }
}

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const rawData = atob(base64);
  const output = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i++) output[i] = rawData.charCodeAt(i);
  return output;
}

function toPushJSON(subscription: PushSubscription): PushSubscriptionJSON | null {
  const json = subscription.toJSON();
  const p256dh = json.keys?.p256dh;
  const auth = json.keys?.auth;
  return json.endpoint && p256dh && auth
    ? { endpoint: json.endpoint, keys: { p256dh, auth } }
    : null;
}

export function getSavedSubscription(): PushSubscriptionJSON | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const json = JSON.parse(raw) as PushSubscriptionJSON | null;
    return json?.endpoint && json.keys?.p256dh && json.keys?.auth ? json : null;
  } catch {
    return null;
  }
}

/** Keep the page's copy in step and tell the server about the endpoint. */
function remember(subscription: PushSubscription): PushSubscriptionJSON | null {
  const parsed = toPushJSON(subscription);
  if (!parsed) return null;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(parsed));
  } catch {
    // private mode: the live subscription still works this session
  }
  void post("/subscribe", { subscription: parsed });
  return parsed;
}

async function liveSubscription(): Promise<PushSubscription | null> {
  const registration = await navigator.serviceWorker.ready;
  return registration.pushManager.getSubscription();
}

// Several places ask for the subscription at once on load (the bootstrap,
// the timer, Settings). Run one repair at a time and let concurrent callers
// share its result. Without this, each caller reads the same stale
// subscription and each replaces it — two drop-and-resubscribe flows
// racing on a real device. (Forcing a second repair while one is under way
// is pointless: the one under way is already reading afresh.)
let inFlight: Promise<PushSubscriptionJSON | null> | null = null;

export function ensurePushSubscription(options: { force?: boolean } = {}): Promise<PushSubscriptionJSON | null> {
  if (!inFlight) {
    inFlight = repairSubscription(options).finally(() => {
      inFlight = null;
    });
  }
  return inFlight;
}

/**
 * The browser's current push subscription, replaced if it is bound to a
 * key the server no longer uses. Returns null when alerts cannot work on
 * this device right now (permission missing, iOS without install, no key).
 */
async function repairSubscription(options: { force?: boolean }): Promise<PushSubscriptionJSON | null> {
  if (alertState() !== "ready") return null;
  const publicKey = await vapidPublicKey();
  if (!publicKey) return null;

  const current = await liveSubscription();
  if (current) {
    const bound = boundKey(current);
    const stale = options.force === true || (bound !== undefined && bound !== publicKey);
    if (!stale) return remember(current);
    // `subscribe` throws while an old subscription exists, so drop it first.
    await current.unsubscribe().catch(() => undefined);
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch {
      // nothing saved
    }
  }

  const registration = await navigator.serviceWorker.ready;
  const fresh = await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToUint8Array(publicKey),
  });
  return remember(fresh);
}

async function withSubscription<T extends { ok: true }>(
  path: string,
  makePayload: (subscription: PushSubscriptionJSON) => unknown,
  success: (body: Record<string, unknown>) => T,
): Promise<T | PushFailure> {
  let subscription = await ensurePushSubscription().catch(() => null);
  if (!subscription) return { ok: false, reason: "unavailable", detail: "no push subscription" };

  let reply = await post(path, makePayload(subscription));
  if (reply.status === 409) {
    // The push service no longer accepts this endpoint: make a fresh one
    // and try exactly once more.
    subscription = await ensurePushSubscription({ force: true }).catch(() => null);
    if (!subscription) return { ok: false, reason: "unavailable", detail: "resubscribe failed" };
    reply = await post(path, makePayload(subscription));
  }
  return reply.status === 200 && reply.body ? success(reply.body) : failure(reply);
}

/** Ask the server to push `title`/`body` when `atMs` arrives. */
export function scheduleAlarm(atMs: number, title: string, body?: string): Promise<ScheduleResult> {
  return withSubscription(
    "/scheduleNext",
    (subscription) => ({ subscription, atMs, title, body }),
    (body) => ({ ok: true, scheduledInMs: Number(body.scheduledInMs ?? 0) }),
  );
}

/** A real end-to-end alert through the push service, seconds from now. */
export function sendTestAlert(): Promise<TestResult> {
  return withSubscription("/test", (subscription) => ({ subscription }), () => ({ ok: true }));
}

/** Remove any pending alarm for this browser. */
export async function cancelAlarm(): Promise<void> {
  const seen = new Map<string, PushSubscriptionJSON>();
  for (const subscription of [
    getSavedSubscription(),
    await liveSubscription()
      .then((live) => (live ? toPushJSON(live) : null))
      .catch(() => null),
  ]) {
    if (subscription) seen.set(subscription.endpoint, subscription);
  }
  await Promise.all([...seen.values()].map((subscription) => post("/cancel", { subscription })));
}

export async function unsubscribePush(): Promise<void> {
  await cancelAlarm();
  try {
    await (await liveSubscription())?.unsubscribe();
  } catch {
    // already gone
  }
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // nothing saved
  }
}
