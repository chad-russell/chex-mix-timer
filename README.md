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

### If alerts aren't arriving

| What you see | Why | What to do |
| --- | --- | --- |
| No notification, ever | Notifications were never allowed, or are blocked | The chip on the timer says exactly what is missing. Follow it. On iPhone that means adding the app to the Home Screen first. |
| It worked last season, but is silent now | The app's push keys were replaced in between, so the old subscription is no longer valid | Open the app once. It replaces the old subscription automatically, then tap **Test alert**. |
| "Alerts are unavailable right now" | The server's queue is unreachable | Keep the screen on: the in-page alarm still works. It usually clears on its own. |
| The notification arrives, but no song | The phone blocks auto-play when the app is opened from a notification | Tap anywhere in the app; the next tap plays. Check Silent Mode and volume. |
| Nothing at all with the screen off | The phone is holding the app back | On Android, exempt the app from battery optimisation. On iOS, check Focus modes. |

## Running it

```sh
npm ci
npm run dev            # Vite on :5173, /api proxied to :8080
npm run server:dev     # API on :8080 (needs Redis + VAPID keys in the environment)
```

Full stack in containers (put a VAPID pair in `.env` first):

```sh
node scripts/vapid-keys.mjs .env     # generates and proves a pair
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
