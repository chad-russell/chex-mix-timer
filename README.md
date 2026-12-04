# Chex Mix Timer

A holiday timer for the classic Chex Mix recipe: four 15-minute rounds, a
song when each round ends, and an alert that still reaches you when the
phone is in your pocket.

Live at **https://chex-mix-timer.crussell.io**.

## What it does

- **Timer** — 15 minutes × 4 rounds (a 10-second *Test Mode* lives in Settings). The
  deadline is an absolute time, so a sleeping or backgrounded phone cannot make it drift.
- **In-page alarm** — the song plays while the app is open, from a local copy, so it does
  not depend on the Wi-Fi at the moment the round ends.
- **Push notification** — when the app is closed or the screen is off. The page hands the
  server its subscription and the round's end time; the server sends the push at that
  moment. Tapping the notification opens the app and plays the song.
- **Works offline** — the app shell and the song are cached on first visit.

### On iPhone

Notifications only work when the app is installed to the Home Screen:
Share → **Add to Home Screen**, open it from there, then tap **Enable Notifications**.
Until then, keep the screen on to hear the alarm.

### Checking that alerts work

Tap **Test alert** on the timer (or *Send Test Alert* in Settings). A real push arrives a
few seconds later — that is the same path a round's alert takes.

## Running it

```sh
npm ci
npm run dev            # Vite on :5173, /api proxied to :8080
npm run server:dev     # API on :8080 (needs Redis + VAPID keys in the environment)
```

Full stack in containers (put a VAPID pair in `.env` first):

```sh
node scripts/vapid-keys.mjs ./vapid.env     # generates and proves a pair
docker compose up
# → http://localhost:8732
```

## How it is put together

| Part | Where | Notes |
| --- | --- | --- |
| Client | `src/` | React + Vite PWA. `src/lib/push.ts`, `audio.ts`, `device.ts` hold the alert logic. |
| Service worker | `public/service-worker.js` | push → notification, notification tap → wake page, subscription rotation, offline cache |
| API | `server/src/index.ts` | Express + BullMQ + web-push. Keeps no subscription registry. |
| Tests | `server/test/`, `e2e/` | scheduler suite against a real Redis and a fake push service; browser smoke test of the built app |
| Keys | `scripts/vapid-keys.mjs` | generate / prove VAPID pairs |

Production: GitHub Actions publishes two images to GHCR on every merge to `main`; they run
as systemd quadlets on the homelab's `bees` host (configured in the `cn` repo) behind the
gateway Caddy.

See [AGENTS.md](AGENTS.md) for the design rules behind the alert and audio paths — each
one is there because something simpler failed in a real kitchen.
