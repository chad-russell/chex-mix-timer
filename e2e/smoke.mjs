// Browser smoke test for the BUILT app (frontend + backend containers).
//
//   docker compose up -d --build --wait     # needs a VAPID pair in .env
//   npm run e2e                             # BASE_URL=http://localhost:8732
//
// Runs in CI (.github/workflows/build-and-publish.yml, job "e2e") and is
// the only test that exercises the real client bundle against the real
// server — it is what caught the client posting to /api/api/… .
//
// Needs Playwright with Chromium: `npm i --no-save playwright &&
// npx playwright install chromium`. On NixOS use the nixpkgs build instead
// and point PLAYWRIGHT_MODULE / PLAYWRIGHT_BROWSERS_PATH at it.
//
// Covers what the server's integration suite cannot: the service worker,
// the audio gesture, the alarm UI, and the client's repair of a push
// subscription that is bound to a previous VAPID key.
//
// Headless Chromium cannot talk to a real push service, so the browser's
// PushManager is stubbed to report a subscription from "last season".

// Set PLAYWRIGHT_MODULE to an absolute index.mjs to use another build (on
// NixOS: the nixpkgs one, with PLAYWRIGHT_BROWSERS_PATH pointed at its browsers).
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE ?? "playwright");
import assert from "node:assert/strict";

const BASE = process.env.BASE_URL ?? "http://localhost:8732";

const results = [];

// Poll `read` until it returns something, and return that. A notification and
// what it carries are read in ONE evaluate: seeing the list in one step and
// reading it in another lost a race on a slow runner, and a `waitForFunction`
// whose async predicate returns an object hands back a handle that reads as
// undefined (Playwright 1.59). Both failed releases on 2026-12-05.
async function readUntil(read, { timeout = 8000, label = "value" } = {}) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await read();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
  throw new Error(`timed out waiting for ${label}`);
}

async function check(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`ok   ${name}`);
  } catch (error) {
    results.push({ name, ok: false });
    console.log(`FAIL ${name}\n     ${String(error.message).split("\n").slice(0, 12).join("\n     ")}`);
  }
}

// Full Chromium in new-headless mode, not the headless shell: the shell
// has no notification service and reports Notification.permission as
// "denied" no matter what is granted.
const browser = await chromium.launch({
  channel: "chromium",
  args: ["--autoplay-policy=document-user-activation-required"],
});

async function newPage({ init, storage = {} } = {}) {
  const context = await browser.newContext({ permissions: ["notifications"] });
  await context.addInitScript(autoplayPolicy.script);
  if (init) await context.addInitScript(init.script, init.arg);
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    // Going offline on purpose makes the browser log failed requests.
    if (message.type() === "error" && !/ERR_INTERNET_DISCONNECTED/.test(message.text())) {
      errors.push(`console: ${message.text()}`);
    }
  });
  await page.addInitScript((entries) => {
    for (const [key, value] of Object.entries(entries)) {
      if (!sessionStorage.getItem("seeded")) localStorage.setItem(key, JSON.stringify(value));
    }
    sessionStorage.setItem("seeded", "1");
  }, storage);
  return { context, page, errors };
}

const { publicKey } = await (await fetch(`${BASE}/api/vapidPublicKey`)).json();
assert.match(publicKey, /^[A-Za-z0-9_-]{87}$/);

// A subscription "from last season": bound to a different key, reported
// the way Chrome reports it (standard base64, with padding).
const toBase64 = (base64Url) =>
  base64Url.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (base64Url.length % 4)) % 4);
const oldKey = toBase64("BOoldOldOldOldOldOldOldOldOldOldOldOldOldOldOldOldOldOldOldOldOldOldOldOldOld");

const stubPush = {
  arg: { oldKey },
  script: ({ oldKey }) => {
    const log = (window.__pushLog = []);
    const make = (key) => ({
      endpoint: `https://push.example.invalid/${key.slice(0, 12)}`,
      expirationTime: null,
      options: { userVisibleOnly: true, applicationServerKey: key },
      toJSON() {
        return {
          endpoint: this.endpoint,
          expirationTime: null,
          keys: { p256dh: "B" + "A".repeat(86), auth: "a".repeat(22) },
        };
      },
      async unsubscribe() {
        log.push("unsubscribe");
        return true;
      },
    });
    let current = make(oldKey);
    PushManager.prototype.getSubscription = async function () {
      log.push("get");
      // Answer with what was current WHEN ASKED, a moment later — as a real
      // browser does: replacing a subscription is a round-trip, so callers
      // that ask "at the same time" on load all get the same stale one. The
      // app asks from more than one place; unless that is coalesced, each of
      // them drops it.
      const snapshot = current;
      await new Promise((resolve) => setTimeout(resolve, 50));
      return snapshot;
    };
    PushManager.prototype.subscribe = async function (init) {
      // Real browsers report applicationServerKey back as a base64 string.
      const bytes = new Uint8Array(init.applicationServerKey);
      let binary = "";
      for (const byte of bytes) binary += String.fromCharCode(byte);
      const key = btoa(binary).replace(/=/g, "");
      log.push("subscribe:" + key.replace(/\+/g, "-").replace(/\//g, "_"));
      current = make(key);
      return current;
    };
  },
};

// Headless Chromium here ignores --autoplay-policy (play() resolves with no
// gesture at all), so model the rule the real browsers apply — no media
// until the user has interacted with the page — explicitly. The "gesture"
// listener is registered at document start, before any app code, so it
// always runs first.
const autoplayPolicy = {
  script: () => {
    let gesture = false;
    for (const type of ["pointerdown", "keydown", "touchend"]) {
      window.addEventListener(type, () => { gesture = true; }, { capture: true });
    }
    const originalPlay = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () {
      if (!gesture) {
        return Promise.reject(
          new DOMException("play() failed because the user didn't interact with the document first.", "NotAllowedError"),
        );
      }
      return originalPlay.apply(this, arguments);
    };
    const RealContext = window.AudioContext;
    window.AudioContext = class extends RealContext {
      get state() { return gesture ? super.state : "suspended"; }
      resume() { return gesture ? super.resume() : new Promise(() => undefined); }
    };
  },
};

const timerState = (extra = {}) => ({
  state_currentRound: 2,
  state_running: false,
  state_endTime: null,
  state_timerEnded: false,
  state_alarmSilenced: false,
  ...extra,
});

try {
  // ── 1. The carried-over subscription is repaired on load ──────────
  {
    const { context, page, errors } = await newPage({
      init: stubPush,
      storage: timerState(),
    });
    await check("loads with no errors", async () => {
      await page.goto(BASE, { waitUntil: "load" });
      await page.getByRole("button", { name: "Start", exact: true }).waitFor();
      assert.deepEqual(errors, []);
    });
    await check("a subscription bound to a previous VAPID key is replaced on load", async () => {
      await page.waitForFunction(() => window.__pushLog.includes("unsubscribe"));
      const log = await page.evaluate(() => window.__pushLog);
      assert.equal(log.filter((entry) => entry === "unsubscribe").length, 1, "old one dropped exactly once");
      assert.ok(log.includes(`subscribe:${publicKey}`), `resubscribed under the current key (${log.join(", ")})`);
    });
    await check("scheduling an alarm reaches the server and is accepted", async () => {
      const [response] = await Promise.all([
        page.waitForResponse((r) => r.url().includes("/api/scheduleNext")),
        page.getByRole("button", { name: "Start", exact: true }).click(),
      ]);
      assert.equal(new URL(response.url()).pathname, "/api/scheduleNext", "hits the right route");
      assert.equal(response.request().method(), "POST");
      assert.equal(response.status(), 200);
      assert.equal((await response.json()).ok, true);
      await page.getByRole("status").filter({ hasText: "Alert scheduled" }).waitFor();
    });
    await check("pausing cancels it", async () => {
      const [cancelled] = await Promise.all([
        page.waitForResponse((r) => r.url().includes("/api/cancel") && r.request().method() === "POST"),
        page.getByRole("button", { name: "Pause", exact: true }).click(),
      ]);
      assert.equal(cancelled.status(), 200);
    });
    await check("the test alert is a real request and reports success", async () => {
      const [sent] = await Promise.all([
        page.waitForResponse((r) => r.url().includes("/api/test")),
        page.getByRole("button", { name: "Test alert" }).click(),
      ]);
      assert.equal(sent.status(), 200);
      await page.getByRole("status").filter({ hasText: "Test alert sent" }).waitFor();
    });
    await check("still no errors after using the app", async () => {
      assert.deepEqual(errors, []);
    });
    await context.close();
  }

  // ── 2. Service worker ────────────────────────────────────────────
  {
    const { context, page, errors } = await newPage({ init: stubPush, storage: timerState() });
    await page.goto(BASE, { waitUntil: "load" });
    await page.getByRole("button", { name: "Start", exact: true }).waitFor();

    await check("service worker takes control and caches the app shell and the song", async () => {
      await page.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 15000 });
      const cached = await page.evaluate(async () => {
        const names = await caches.keys();
        const requests = [];
        for (const name of names) {
          const cache = await caches.open(name);
          requests.push(...(await cache.keys()).map((r) => new URL(r.url).pathname));
        }
        return requests;
      });
      assert.ok(cached.includes("/audio/stir-it-up.mp3"), cached.join(", "));
      assert.ok(cached.includes("/"), cached.join(", "));
    });

    await check("the song is served whole to a range request", async () => {
      const status = await page.evaluate(async () => {
        const response = await fetch("/audio/stir-it-up.mp3", { headers: { Range: "bytes=0-99" } });
        return { status: response.status, length: (await response.arrayBuffer()).byteLength };
      });
      assert.equal(status.status, 200);
      assert.equal(status.length, 3071303);
    });

    await check("a push with no payload still raises a notification", async () => {
      const [worker] = context.serviceWorkers();
      assert.ok(worker, "service worker present");
      await worker.evaluate(() => { self.dispatchEvent(new PushEvent("push")); });
      const notification = await readUntil(() => page.evaluate(async () => {
        const [shown] = await (await navigator.serviceWorker.ready).getNotifications();
        return shown && { tag: shown.tag, title: shown.title, body: shown.body };
      }), { label: "the pushed notification" });
      assert.deepEqual(notification, { tag: "chex-alarm", title: "Chex Mix Timer", body: "Time to mix!" });
    });

    await check("a notification raised while the page is on screen is silent, and keeps what a tap needs", async () => {
      // The page is on screen here, so the service worker asks for silence:
      // it is the page that plays the song. Chromium refuses a silent
      // notification that also carries a vibration pattern, and that refusal
      // used to send this one through the bare fallback: not silent, so it
      // sounded over the song, and without the data a tap is handled by.
      const notification = await readUntil(() => page.evaluate(async () => {
        const [shown] = await (await navigator.serviceWorker.ready).getNotifications();
        return shown && { tag: shown.tag, silent: shown.silent, requireInteraction: shown.requireInteraction, data: shown.data };
      }), { label: "the notification" });
      assert.equal(notification.tag, "chex-alarm");
      assert.equal(notification.silent, true, "silent while the page is on screen");
      assert.equal(notification.requireInteraction, true, "stays until it is dismissed");
      assert.deepEqual(notification.data, { kind: "alarm", url: "/?alarm=1" });
    });

    await check("a second alert replaces the first instead of stacking", async () => {
      const [worker] = context.serviceWorkers();
      await worker.evaluate(() => {
        self.dispatchEvent(new MessageEvent("message", {
          data: { type: "show-notification", title: "Round 2 Over!", body: "local", kind: "alarm" },
        }));
      });
      await page.waitForFunction(async () => {
        const registration = await navigator.serviceWorker.ready;
        const [n] = await registration.getNotifications();
        return n && n.title === "Round 2 Over!";
      });
      const count = await page.evaluate(async () => (await (await navigator.serviceWorker.ready).getNotifications()).length);
      assert.equal(count, 1);
    });

    await check("tapping the notification wakes the page and tells it why", async () => {
      await page.evaluate(() => {
        window.__clicks = 0;
        navigator.serviceWorker.addEventListener("message", (event) => {
          if (event.data && event.data.type === "alarm-click") window.__clicks += 1;
        });
      });
      const [worker] = context.serviceWorkers();
      await worker.evaluate(async () => {
        const registration = self.registration;
        const [notification] = await registration.getNotifications();
        self.dispatchEvent(new NotificationEvent("notificationclick", { notification }));
      });
      await page.waitForFunction(() => window.__clicks === 1);
    });

    await check("the app still opens offline", async () => {
      await context.setOffline(true);
      try {
        await page.reload({ waitUntil: "domcontentloaded" });
        await page.getByRole("button", { name: "Start", exact: true }).waitFor({ timeout: 15000 });
        const song = await page.evaluate(async () => (await fetch("/audio/stir-it-up.mp3")).status);
        assert.equal(song, 200, "song available offline");
      } finally {
        await context.setOffline(false);
      }
    });

    await check("a notification raised with no page on screen sounds and vibrates", async () => {
      // The sleeping-phone case: nothing is on screen, so the notification is
      // the only thing that can get anyone's attention.
      await page.close();
      await context.serviceWorkers()[0].evaluate(() => { self.dispatchEvent(new PushEvent("push")); });
      const late = await context.newPage();
      await late.goto(BASE, { waitUntil: "load" });
      const notification = await readUntil(() => late.evaluate(async () => {
        const [shown] = await (await navigator.serviceWorker.ready).getNotifications();
        return shown && { tag: shown.tag, silent: shown.silent, vibrate: shown.vibrate, requireInteraction: shown.requireInteraction };
      }), { label: "the notification" });
      assert.equal(notification.silent, false, "not silent: nothing else will be heard");
      assert.deepEqual(notification.vibrate, [300, 100, 300, 100, 600]);
      assert.equal(notification.requireInteraction, true, "stays until it is dismissed");
    });

    await check("no errors from the service worker flows", async () => {
      assert.deepEqual(errors, []);
    });
    await context.close();
  }

  // ── 3. Alarm while the screen stays on (the common case) ─────────
  {
    const { context, page, errors } = await newPage({
      init: stubPush,
      storage: timerState({ cfg_testMode: true, state_currentRound: 1 }),
    });
    await page.goto(BASE, { waitUntil: "load" });
    await check("a timer started with a tap rings by itself when the round ends", async () => {
      await page.getByRole("button", { name: "Start", exact: true }).click();
      try {
        await page.getByRole("heading", { name: "Round 1 Over!" }).waitFor({ timeout: 20000 });
      } catch (error) {
        // What did the page think was going on?
        const state = await page.evaluate(() => ({
          shown: document.querySelector(".timer-progress")?.textContent,
          buttons: [...document.querySelectorAll("button")].map((b) => b.textContent.trim()).filter(Boolean),
          testMode: localStorage.getItem("cfg_testMode"),
          running: localStorage.getItem("state_running"),
          ended: localStorage.getItem("state_timerEnded"),
        }));
        throw new Error(`${JSON.stringify(state)}\n${error.message}`);
      }
      // No further tap: the Start tap unlocked audio.
      await page.getByRole("button", { name: "Stop Playing" }).waitFor({ timeout: 8000 });
      assert.equal(await page.getByRole("button", { name: "Play Song" }).count(), 0, "not stuck on the blocked state");
    });
    await check("stopping the song moves on to the next round", async () => {
      await page.getByRole("button", { name: "Stop Playing" }).click();
      await page.getByRole("button", { name: "Start Round 2" }).waitFor();
    });
    await check("no errors during the alarm", async () => {
      assert.deepEqual(errors, []);
    });
    await context.close();
  }

  // ── 3b. The round ends while another screen is showing ────────────
  {
    const { context, page, errors } = await newPage({
      init: stubPush,
      storage: timerState({ cfg_testMode: true, state_currentRound: 1 }),
    });
    await page.goto(BASE, { waitUntil: "load" });
    await check("a round that ends on another screen still rings, and takes the screen back", async () => {
      // The timer used to live only on its own screen. Reading the recipe
      // while a round ran meant no alarm at all until the Timer screen came
      // back. The push that did arrive was shown silently, because a page
      // was visible: the service worker assumes a visible page is ringing.
      await page.getByRole("button", { name: "Start", exact: true }).click();
      await page.getByRole("button", { name: "Recipe", exact: true }).click();
      await page.getByRole("heading", { name: "Traditional Chex Party Mix" }).waitFor();
      await page.getByRole("heading", { name: "Round 1 Over!" }).waitFor({ timeout: 20000 });
      await page.getByRole("button", { name: "Stop Playing" }).waitFor({ timeout: 8000 });
      // The recipe is still in the document for a moment while it fades out,
      // so wait for it to leave instead of counting it.
      await page
        .getByRole("heading", { name: "Traditional Chex Party Mix" })
        .waitFor({ state: "detached", timeout: 5000 });
    });
    await check("no errors when the round ends on another screen", async () => {
      assert.deepEqual(errors, []);
    });
    await context.close();
  }

  // ── 4. Opened from a notification: no gesture yet ─────────────────
  {
    const { context, page, errors } = await newPage({
      init: stubPush,
      storage: timerState({ state_running: true, state_endTime: Date.now() - 60000 }),
    });
    await page.goto(`${BASE}/?alarm=1`, { waitUntil: "load" });
    await check("the alarm screen explains itself and asks for a tap", async () => {
      await page.getByRole("heading", { name: "Round 2 Over!" }).waitFor();
      await page.getByRole("button", { name: "Play Song" }).waitFor();
      await page.getByText("Your phone blocked auto-play", { exact: false }).waitFor();
    });
    await check("one tap plays the song", async () => {
      await page.getByRole("button", { name: "Play Song" }).click();
      await page.getByRole("button", { name: "Stop Playing" }).waitFor({ timeout: 8000 });
    });
    await check("the next round can be started straight from the alarm screen", async () => {
      await page.getByRole("button", { name: "Start Round 3" }).click();
      await page.getByRole("button", { name: "Pause" }).waitFor();
      assert.equal(await page.getByRole("button", { name: "Stop Playing" }).count(), 0, "the song stopped");
    });
    await check("no errors in the from-notification flow", async () => {
      assert.deepEqual(errors, []);
    });
    await context.close();
  }

  // ── 5. Without notification permission ───────────────────────────
  {
    const context = await browser.newContext(); // no "notifications" permission
    await context.addInitScript(autoplayPolicy.script);
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.goto(BASE, { waitUntil: "load" });
    await check("offers to enable notifications instead of pretending alerts are on", async () => {
      await page.getByRole("button", { name: "Enable Notifications" }).waitFor();
      assert.equal(await page.getByText("Alerts on", { exact: false }).count(), 0);
    });
    await check("no errors without permission", async () => assert.deepEqual(errors, []));
    await context.close();
  }
} finally {
  await browser.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
