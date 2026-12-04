# Repository Guidelines

Chex Mix Timer: a holiday party timer (15 minutes × 4 rounds, with the
stir-every-15-minutes song). A React + Vite PWA with a small Node backend
whose only job is delivering each round's alert as a Web Push notification
when the app is not in the foreground.

## Project Structure & Module Organization

- `src/`: React + TypeScript client.
  - Components: `src/components/Timer.tsx` (the timer, the alarm, the alert status), `Recipe.tsx`, `Settings.tsx`.
  - `src/lib/push.ts`: Web Push from the page's side — subscription repair, scheduling, test alerts.
  - `src/lib/audio.ts`: the alarm sound (song + fallback), the audio-unlock gesture, Media Session.
  - `src/lib/device.ts`: platform facts (iOS, installed app, push capability, alert state).
  - `src/lib/serviceWorker.ts`: page side of the service worker.
  - Hooks: `src/hooks/useLocalStorage.ts`, `useDisplayMode.ts`.
- `public/service-worker.js`: push → notification, notification click → wake the page, subscription rotation, offline cache. Plain JS, shipped as-is.
- `public/audio/stir-it-up.mp3`: the alarm song (~3 MB).
- `server/src/index.ts`: Express + BullMQ + web-push. No subscription registry; see below.
- `server/test/integration.test.mjs`: end-to-end suite for the scheduler.
- `scripts/vapid-keys.mjs`: generate / prove VAPID key pairs.
- `docker/nginx.conf`: static frontend + `/api/` proxy to the `backend` container.
- `Containerfile.backend`, `Containerfile.frontend`: the two published images.
- Config: `vite.config.ts`, `tailwind.config.js`, `eslint.config.js`, `tsconfig*.json`.
- Deployment: GitHub Actions builds both images on every merge to `main` and publishes `ghcr.io/chad-russell/chex-mix-timer-{backend,frontend}:latest`. Production runs them as systemd quadlets on `bees` (config lives in the `cn` repo, `hosts/bees/chex-mix-timer*`), behind the gateway Caddy at https://chex-mix-timer.crussell.io.

## Build, Test, and Development Commands

- `npm run dev`: Vite dev server with `/api` proxied to `localhost:8080` (the service worker is not registered in dev — it caches the app shell).
- `npm run server:dev`: build + run the backend on `:8080`.
- `npm run build`: type-check (`tsc -b`) and build the client to `dist/`.
- `npm run lint`: ESLint. The tree is lint-clean; keep it that way (CI enforces it).
- `npm run server:test`: build the backend, then run the integration suite. Needs a throwaway Redis at `REDIS_TEST_URL` (default `redis://127.0.0.1:6379`); the database is flushed.
  `podman run --rm -d -p 127.0.0.1:6399:6379 docker.io/library/redis:7-alpine`
  `REDIS_TEST_URL=redis://127.0.0.1:6399 npm run server:test`
- `npm run e2e`: browser smoke test of the built app (`e2e/smoke.mjs`) — service worker, audio gesture, alarm UI, and the client's repair of a stale push subscription. Needs the stack up (`docker compose up -d --build --wait`, VAPID pair in `.env`) and Playwright with Chromium.
- `docker compose up` runs the whole stack locally (`docker-compose.yml`); put a VAPID pair in `.env` first.

## How alerts work (read before touching push or audio)

Two independent paths ring at the end of a round:

1. **In-page alarm** — works whenever the page is running and visible (or on a desktop, merely open). Plays the song from a locally cached copy.
2. **Web Push** — works when the page is closed, frozen (phone screen off), or in the background on a phone. The page hands the server its subscription plus the round's end time; BullMQ holds a delayed job that signs and sends the push. The queue lives in Redis, so a backend restart mid-round loses nothing.

Rules that exist because each one was a real failure:

- **Nothing fails silently.** Every scheduling call returns a result the UI shows. A 503 (queue down) or 409 (subscription gone) is surfaced, never swallowed.
- **The subscription must be live.** `ensurePushSubscription()` asks the browser for the current subscription on every load and replaces one bound to a different VAPID key than the server advertises (what a subscription carried over from a previous season is). On 409 it resubscribes and retries once. The service worker handles `pushsubscriptionchange`.
- **Job ids are unique per schedule** and the worker skips any job that is not the *current* one for its endpoint. (Keying jobs by endpoint made `add()` a silent no-op whenever the previous job still existed, which cancelled the next round's alert.)
- **Sends are bounded and classified.** 20 in flight, 10 s socket timeout, 15 s cap. 429/408/5xx/network errors retry with backoff; 400/403/404/410 mark the endpoint dead so the client is told to resubscribe; other 4xx complete without retry.
- **`TTL` is an hour, urgency high** — a dozing phone still gets the alert.
- **iOS only delivers Web Push to Home Screen apps.** `pushNeedsInstall()` is what the UI's install hint keys off.
- **Audio needs a gesture, and the gesture does not survive backgrounding or "opened from a notification".** `unlockAudio()` unlocks the single shared `<audio>` element with a real, *unmuted* play of a tiny silent sample, synchronously inside a gesture (a muted play does not count on iPhone). When `playAlarm()` resolves to `null`, the page has been refused and must ask for a tap — the next tap anywhere retries.
- **The service worker always shows a notification for a push** (a push that shows nothing can get the subscription revoked), silently if the visible page is already ringing, under a stable `tag` so local and pushed notifications coalesce.

## VAPID keys

`VAPID_PUBLIC_KEY` is a 65-byte uncompressed P-256 point and `VAPID_PRIVATE_KEY` is the **raw 32-byte scalar**, both base64url — exactly what web-push's `Buffer.from(privateKey, "base64url")` expects.

- Generate with `node scripts/vapid-keys.mjs ./vapid.env`. It **proves** the pair before writing: the scalar derives to the point, and a real web-push VAPID header verifies under the public key.
- Prove an existing pair with `node scripts/vapid-keys.mjs --verify ./vapid.env`.
- The backend runs the same check at boot and refuses to start on a bad pair.
- **Never slice a private scalar off the tail of a PKCS#8/DER export.** On current Node that export ends with the *public* key. A pair made that way has perfect-looking shapes and signs nothing; it 403'd every push in production for an hour on 2026-12-03.
- Rotating the pair invalidates every existing subscription; clients resubscribe on their next visit.

## Coding Style & Naming Conventions

- Language: TypeScript + React 19. ES modules; the server is ESM on Node 22.
- Linting: ESLint with `typescript-eslint`, React Hooks, and Vite refresh rules. `npm run lint` passes with zero problems — keep it so.
- Components: PascalCase filenames. Hooks/utilities: camelCase; hooks start with `use`.
- Styling: Tailwind + daisyUI. Prefer utility classes over custom CSS; keep globals in `src/index.css`/`App.css`.
- Do not add `any`; narrow `unknown` instead. Express error handlers keep their four parameters (comment the unused one).

## Testing Guidelines

- Server: extend `server/test/integration.test.mjs`. It runs the real server process against Redis and a local fake push service and decodes each recorded push the way a browser would. Prefer a new `check(...)` subtest over a new file.
- Client: no component test framework yet. For behavior, add a `check(...)` to `e2e/smoke.mjs`. Headless Chromium cannot talk to a real push service, so the suite stubs `PushManager` and models the autoplay rule (no media until a user gesture) explicitly.
- `npm run lint`, `npm run build`, `npm run server:test` and `npm run e2e` all run in CI on every PR.

## Commit & Pull Request Guidelines

- Commits: Conventional Commits (`feat:`, `fix:`, `chore:`, `refactor:`). Imperative, concise subjects.
- PRs: summary, what user-visible behavior changed, and how it was verified. Note any change to the alert/sound flow explicitly — that is the part people rely on in a kitchen.
- Bump `version` in `package.json` for anything a user would notice; the app shows it in Settings.

## Security & Configuration Tips

- Secrets come from the environment (`REDIS_URL`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`). Never commit a real pair — a dev pair once lived in `mprocs.yaml` in this public repo.
- The scheduling API is public and unauthenticated by design: it can only push to a subscription the caller already holds. It is rate-limited per IP and validates payload shape and size; keep it that way.
- `public/` is served as-is; make sure you have rights to media there.
- `server/test/fixtures/` holds a throwaway self-signed certificate for the fake push service — a public test fixture, not a secret.
