// Chex Mix Timer — service worker.
//
// Three jobs, in order of importance:
//   1. Turn push messages into notifications, and make tapping one wake
//      the page up so it can play the song.
//   2. Keep a subscription alive across VAPID key changes and browser-
//      initiated subscription rotation (pushsubscriptionchange).
//   3. Cache the app shell and the song, so the app opens and the alarm
//      sounds even on terrible party Wi-Fi.
//
// Plain JavaScript on purpose: it ships as-is from public/.

const CACHE = "chexmix-v2";
const SHELL = ["/", "/manifest.webmanifest", "/icon-192.png", "/icon-512.png"];
const SONG = "/audio/stir-it-up.mp3";

const sameOrigin = (url) => new URL(url).origin === self.location.origin;

function base64ToBytes(value) {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (value.length % 4)) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

async function visiblePage() {
  const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
  return windows.find((client) => sameOrigin(client.url) && client.visibilityState === "visible");
}

// ── Notifications ─────────────────────────────────────────────────

/**
 * Show a notification. One per kind (`tag`), so a push that arrives
 * while the page has already raised a local notification replaces it
 * instead of stacking a second one — that duplication was a bug here.
 *
 * Always shown, even with the page on screen: a push that shows nothing
 * can get the subscription revoked by the browser. But silently in that
 * case, so it never talks over the song the page is already playing.
 */
async function notify({ title, body, kind }) {
  const alarm = kind !== "test";
  const silent = alarm && Boolean(await visiblePage());
  const options = {
    body,
    icon: "/icon-192.png",
    badge: "/icon-192.png",
    tag: alarm ? "chex-alarm" : "chex-test",
    renotify: alarm,
    requireInteraction: alarm,
    silent,
    // A silent notification must not carry a vibration pattern. Chromium
    // refuses the whole call ("Silent notifications must not specify
    // vibration patterns"), and until 2026-12-05 that refusal sent every
    // notification raised while the page was on screen through the bare
    // fallback below: not silent, so it sounded over the song, and without
    // the data a tap is handled by.
    ...(silent ? {} : { vibrate: [300, 100, 300, 100, 600] }),
    timestamp: Date.now(),
    data: { kind, url: alarm ? "/?alarm=1" : "/" },
  };
  try {
    await self.registration.showNotification(title, options);
  } catch {
    // An option this browser rejects: fall back to the bare minimum.
    await self.registration.showNotification(title, { body, tag: options.tag });
  }
}

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    try {
      data = { body: event.data.text() };
    } catch {
      // no payload
    }
  }
  const title = String(data.title || "Chex Mix Timer").slice(0, 80);
  const body = String(data.body || "Time to mix!").slice(0, 200);
  const kind = data.kind === "test" ? "test" : "alarm";
  event.waitUntil(notify({ title, body, kind }).catch(() => undefined));
});

// A page in the background whose JavaScript is still running (a desktop
// tab, say) asks for the same notification, so the reason for the music
// is on screen too.
self.addEventListener("message", (event) => {
  const data = event.data;
  if (data && data.type === "show-notification") {
    event.waitUntil(
      notify({ title: data.title, body: data.body, kind: data.kind }).catch(() => undefined),
    );
  }
});

/**
 * Tapping the notification brings the page forward and tells it why. The
 * page cannot assume this tap counts as a user gesture for audio — in
 * practice it does not when the page had to be (re)loaded — so it tries
 * to play and otherwise puts a single "tap to play" in front of the user.
 */
self.addEventListener("notificationclick", (event) => {
  const kind = (event.notification.data && event.notification.data.kind) || "alarm";
  event.notification.close();
  event.waitUntil(
    (async () => {
      const url = new URL(kind === "test" ? "/" : "/?alarm=1", self.location.origin).href;
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const page = windows.find((client) => sameOrigin(client.url) && "focus" in client);
      if (page) {
        // Tell the page first. Focusing is a bonus the browser may refuse
        // (it needs the tap's user gesture); it must never gate the wake-up.
        page.postMessage({ type: "alarm-click", kind });
        await page.focus().catch(() => undefined);
        return;
      }
      await self.clients.openWindow(url);
    })().catch(() => undefined),
  );
});

// The browser rotated or dropped the subscription (it does this after a
// while, and after a week or so of disuse). Re-subscribe under the key
// the server advertises now, tell the server, and tell any open page so
// it can re-arm a running round. Without this the stored endpoint rots
// and pushes to it 404 or 410 forever.
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(
    (async () => {
      const response = await fetch("/api/vapidPublicKey", { cache: "no-store" });
      const { publicKey } = await response.json();
      if (!publicKey) return;
      const subscription = await self.registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: base64ToBytes(publicKey),
      });
      await fetch("/api/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ subscription: subscription.toJSON() }),
      });
      const pages = await self.clients.matchAll({ includeUncontrolled: true });
      for (const page of pages) {
        page.postMessage({ type: "push-subscription-changed", subscription: subscription.toJSON() });
      }
    })().catch(() => undefined),
  );
});

// ── Caching ───────────────────────────────────────────────────────

self.addEventListener("install", (event) => {
  const warm = async () => {
    const cache = await caches.open(CACHE);
    // One by one, so being offline at the wrong moment cannot fail the
    // whole install.
    await Promise.all([...SHELL, SONG].map((url) => cache.add(url).catch(() => undefined)));
  };
  event.waitUntil(warm());
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) {
        if (key !== CACHE) await caches.delete(key);
      }
      await self.clients.claim();
    })(),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (!sameOrigin(url) || url.pathname.startsWith("/api/")) return; // never the API

  if (request.mode === "navigate") {
    event.respondWith(networkFirst(request));
  } else if (url.pathname === SONG || url.pathname.startsWith("/audio/")) {
    event.respondWith(cacheFirstWholeBody(request));
  } else {
    event.respondWith(staleWhileRevalidate(event, request));
  }
});

async function networkFirst(request) {
  const cache = await caches.open(CACHE);
  try {
    const response = await fetch(request);
    if (response.ok) await cache.put(request, response.clone());
    return response;
  } catch {
    return (await cache.match(request)) || (await cache.match("/")) || Response.error();
  }
}

async function staleWhileRevalidate(event, request) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(request);
  const refresh = fetch(request)
    .then(async (response) => {
      if (response.ok) await cache.put(request, response.clone());
      return response;
    })
    .catch(() => undefined);
  if (cached) {
    event.waitUntil(refresh);
    return cached;
  }
  return (await refresh) || Response.error();
}

/**
 * Media elements ask with Range headers. Fetch the whole file once, cache
 * that, and answer any later range request with it — a complete 200 is a
 * valid answer to a range request, whereas caching a 206 would leave
 * every other range broken.
 */
async function cacheFirstWholeBody(request) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(SONG, { ignoreSearch: true });
  if (cached) return cached;
  try {
    const response = await fetch(new Request(SONG, { cache: "reload" }));
    if (response.ok) await cache.put(SONG, response.clone());
    return response;
  } catch {
    return Response.error();
  }
}
