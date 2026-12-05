# Repository Guidelines

Chex Mix Timer: a holiday party timer (15 minutes × 4 rounds, with the
stir-every-15-minutes song). A React + Vite PWA with a small Node backend
whose only job is delivering each round's alert as a Web Push notification
when the app is not in the foreground.

## How this repo is managed

**This repo is worked on almost entirely by coding agents.** The owner
(Chad) set that direction on 2026-12-04. What follows is the working model;
keep it true.

- **No standing checkout, anywhere.** Not on bee, not on bees, not on a
  laptop. Serving depends on no clone at all: production runs images from
  GHCR as quadlets on bees, and that configuration lives in the `cn` repo
  (`hosts/bees/chex-mix-timer*`). Clone to scratch for each task and delete
  it when done, so nothing can go stale — after the 2026-12-03 history
  rewrite there was nothing to re-clone for exactly this reason.
- **One source of truth:** `https://github.com/chad-russell/chex-mix-timer`
  (`main`). GitHub Actions is the only CI.
- **Commits are authored as `Glen <glen@noreply.git.crussell.io>`**, the
  household's agent identity, so history says who did the work. This only
  holds if PRs are rebase-merged (see "Making a change"); a squash is
  authored as the owner. The agent opens the PR with the owner's GitHub
  login, because that is the only credential on bee.
- **Tool state is never committed.** `.crush/`, `.codex/`, `.cursor/`,
  `.opencode/` and friends are gitignored. They are machine-local; a
  committed `.crush/crush.db` is how a VAPID key once reached this public
  repo.
- **History was rewritten on 2026-12-03** to remove that key. Any commit
  SHA quoted in older notes, images or conversations from before
  2026-12-04 may no longer resolve; refer to changes by date and subject.

### Getting a working copy

```sh
git clone https://github.com/chad-russell/chex-mix-timer "$SCRATCH/chex-mix-timer"
cd "$SCRATCH/chex-mix-timer"
npm ci
```

`$SCRATCH` is `/tmp/opencode` on bee. Then use the commands under
"Build, Test, and Development Commands".

### Making a change

1. Branch, commit, push, open a PR against `main`.
2. CI runs `verify` (lint, build, scheduler suite) and `e2e` (the built
   app in a browser) on every PR. The two image builds run only when the
   image inputs changed (`.github/scripts/image-inputs-changed.sh` decides,
   and fails open).
3. Merge once CI is green:

       gh pr merge <n> --repo chad-russell/chex-mix-timer --rebase --delete-branch

   Rebase, not squash. `main` stays a linear list of changes and each commit
   keeps its author. **Do not squash:** GitHub authors a squash commit as
   whoever opened the PR — the owner's login — even for a single-commit PR,
   which erases the fact that an agent did the work (`c8299bb`, 2026-12-04,
   was meant to be Glen's).

**Who may merge.** Agents may merge their own PR once CI is green, for:
docs; tests; CI and tooling; dependency updates; and app changes that come
with a test that would have failed without them. **Leave for Chad:** the
behaviour of alerts, push or audio; anything touching VAPID keys or other
secrets; the deployment contract (Containerfiles, `docker/`, compose, and
anything in the `cn` repo); and new dependencies that run install scripts.

If a change makes a user-visible difference to the alert or the sound,
say so explicitly in the PR — that is the part people rely on in a kitchen.

### After a merge

If the image inputs changed, merging publishes
`ghcr.io/chad-russell/chex-mix-timer-{backend,frontend}:latest`. bees
picks that up on its own at the next `podman-auto-update` run (twice a
night: shortly after midnight, and 04:30–05:15). To roll out right away:

```bash
ssh -o IdentitiesOnly=yes crussell@10.10.0.6
sudo podman pull ghcr.io/chad-russell/chex-mix-timer-backend:latest
sudo podman pull ghcr.io/chad-russell/chex-mix-timer-frontend:latest
sudo systemctl restart chex-mix-timer-backend.service chex-mix-timer-frontend.service
curl -s http://127.0.0.1:8732/api/health      # {"ok":true,...}
```

Mind zsh when scripting over SSH: write `${img}:latest`, not `$img:latest`
(`:l` is a modifier there).

### Reporting problems with the production service

Crash-loop, 403s on every push, or `/api/health` not `ok` on
https://chex-mix-timer.crussell.io/api/health → look at bees first:

```bash
systemctl status chex-mix-timer-{redis,backend,frontend}
sudo journalctl -u chex-mix-timer-backend -n 50
```

The backend refuses to start on a VAPID pair that cannot sign, and says
why. Rotating keys is a `cn` change: see "VAPID keys" below and
`secrets/secrets.nix` there.

"A round ended and nothing arrived" is answered by the backend's own log,
which records what became of every push:

```bash
sudo journalctl -u chex-mix-timer-backend | grep 'job alarm'
#   delivered                                   reached the push service
#   subscription rejected as gone (404|410|403) that phone must resubscribe (it does, by itself)
#   push rejected for good (400 <reason>)       OUR request is wrong; read the reason
```

Judge a round by its `alarm` job, never by whether a test alert arrived:
on 2026-12-04 every test alert was delivered and every round's push was
refused, because the two differed by one header (see "How alerts work").

## Project Structure & Module Organization

- `src/`: React + TypeScript client.
  - Components: `src/components/Timer.tsx` (the timer, the alarm, the alert status), `Recipe.tsx`, `Settings.tsx`.
  - `src/lib/push.ts`: Web Push from the page's side — subscription repair, scheduling, test alerts.
  - `src/lib/audio.ts`: the alarm sound (song + fallback), the audio-unlock gesture, Media Session.
  - `src/lib/device.ts`: platform facts (iOS, installed app, push capability, alert state).
  - `src/lib/serviceWorker.ts`: page side of the service worker.
  - Hooks: `src/hooks/useLocalStorage.ts`, `useDisplayMode.ts`.
- `public/service-worker.js`: push → notification, notification click → wake the page, subscription rotation, offline cache. Plain JS, shipped as-is.
- `public/keep-awake-test.html` (+ `.json`): an experiment page, not linked from the app. It checks whether an iPhone keeps a Home Screen web app running, screen off, while an inaudible audio track plays. Added 2026-12-05 to decide whether the timer can play the song itself when the phone is asleep; remove it once that is settled.
- `public/audio/stir-it-up.mp3`: the alarm song (~3 MB).
- `server/src/index.ts`: Express + BullMQ + web-push. No subscription registry; see below.
- `server/test/integration.test.mjs`: end-to-end suite for the scheduler.
- `e2e/smoke.mjs`: browser suite against the built images.
- `scripts/vapid-keys.mjs`: generate / prove VAPID key pairs.
- `.github/scripts/image-inputs-changed.sh`: decides whether a change requires publishing images.
- `docker/nginx.conf`: static frontend + `/api/` proxy to the `backend` container.
- `Containerfile.backend`, `Containerfile.frontend`: the two published images.
- Config: `vite.config.ts`, `tailwind.config.js`, `eslint.config.js`, `tsconfig*.json`.
- Deployment: GitHub Actions builds both images on merges that change their inputs and publishes `ghcr.io/chad-russell/chex-mix-timer-{backend,frontend}:latest`. Production runs them as systemd quadlets on `bees` (config lives in the `cn` repo, `hosts/bees/chex-mix-timer*`), behind the gateway Caddy at https://chex-mix-timer.crussell.io.

## Build, Test, and Development Commands

- `npm run dev`: Vite dev server with `/api` proxied to `localhost:8080` (the service worker is not registered in dev — it caches the app shell).
- `npm run server:dev`: build + run the backend on `:8080`.
- `npm run build`: type-check (`tsc -b`) and build the client to `dist/`.
- `npm run lint`: ESLint. The tree is lint-clean; keep it that way (CI enforces it).
- `npm run server:test`: build the backend, then run the integration suite. Needs a throwaway Redis at `REDIS_TEST_URL` (default `redis://127.0.0.1:6379`); the database is flushed.
- `npm run e2e`: browser suite of the built app (`e2e/smoke.mjs`) — service worker, audio gesture, alarm UI, and the client's repair of a stale push subscription. Needs the stack up (`docker compose --env-file .env up -d --build --wait`, VAPID pair in `.env`) and Playwright with Chromium. `BASE_URL` defaults to `http://localhost:8732`.

### On a podman-only NixOS host (bee)

There is no Docker and no compose provider on bee. These are the
equivalents, all exercised on 2026-12-03:

```sh
# Redis for the scheduler suite
podman run --rm -d -p 127.0.0.1:6399:6379 docker.io/library/redis:7-alpine
REDIS_TEST_URL=redis://127.0.0.1:6399 npm run server:test

# The compose file, against a throwaway podman socket
node scripts/vapid-keys.mjs .env
podman system service --time=0 unix:///tmp/opencode/podman.sock &
export DOCKER_HOST=unix:///tmp/opencode/podman.sock
nix shell nixpkgs#docker-compose -c docker-compose --env-file .env up -d --build --wait
nix shell nixpkgs#docker-compose -c docker-compose --env-file .env down -v   # afterwards

# Playwright: the generic Chromium build does not link on NixOS; use nixpkgs'
export PLAYWRIGHT_MODULE="$(nix build --no-link --print-out-paths nixpkgs#playwright-driver)/index.mjs"
export PLAYWRIGHT_BROWSERS_PATH="$(nix build --no-link --print-out-paths nixpkgs#playwright-driver.browsers)"
npm run e2e
```

Stop the `podman system service` by PID when done (`pkill -f` with the
pattern in its own command line kills the calling shell too).

## How alerts work (read before touching push or audio)

Two independent paths ring at the end of a round:

1. **In-page alarm** — works whenever the page is running and visible (or on a desktop, merely open). Plays the song from a locally cached copy.
2. **Web Push** — works when the page is closed, frozen (phone screen off), or in the background on a phone. The page hands the server its subscription plus the round's end time; BullMQ holds a delayed job that signs and sends the push. The queue lives in Redis, so a backend restart mid-round loses nothing.

Rules that exist because each one was a real failure:

- **Nothing fails silently.** Every scheduling call returns a result the UI shows. A 503 (queue down) or 409 (subscription gone) is surfaced, never swallowed.
- **The subscription must be live.** `ensurePushSubscription()` asks the browser for the current subscription on every load and replaces one bound to a different VAPID key than the server advertises (what a subscription carried over from a previous season is). On 409 it resubscribes and retries once. The service worker handles `pushsubscriptionchange`.
- **One subscription repair at a time.** `ensurePushSubscription()` coalesces concurrent calls. The bootstrap, the timer and Settings all ask on load; without coalescing each read the same stale subscription and each replaced it.
- **Job ids are unique per schedule** and the worker skips any job that is not the *current* one for its endpoint. (Keying jobs by endpoint made `add()` a silent no-op whenever the previous job still existed, which cancelled the next round's alert.)
- **Sends are bounded and classified.** 20 in flight, 10 s socket timeout, 15 s cap. 429/408/5xx/network errors retry with backoff; 400/403/404/410 mark the endpoint dead so the client is told to resubscribe; other 4xx complete without retry.
- **`TTL` is an hour, urgency high** — a dozing phone still gets the alert.
- **iOS only delivers Web Push to Home Screen apps.** `pushNeedsInstall()` is what the UI's install hint keys off.
- **Audio needs a gesture, and the gesture does not survive backgrounding or "opened from a notification".** `unlockAudio()` unlocks the single shared `<audio>` element with a real, *unmuted* play of a tiny silent sample, synchronously inside a gesture (a muted play does not count on iPhone). When `playAlarm()` resolves to `null`, the page has been refused and must ask for a tap — the next tap anywhere retries.
- **Apple's push service is stricter than Google's, and a 400 from it is not "subscription gone".** It refused the `Topic` header a round was sent with (`alarm`) while a test alert's (`test`) passed: 400 on every real round of 2026-12-04, so no iPhone was woken at the end of a round. The server now sends Apple no Topic (optional there; the service worker's `tag` already collapses duplicates). Its 400s are bad requests and are logged with the service's `reason`; only 404/410 (and 403, another key's subscription) mark an endpoint dead.
- **The timer is mounted on every screen.** Its clock, alarm and song run whether the Timer, Recipe or Settings screen is showing, and a round ending brings the Timer screen forward. It used to live only on its own screen: a round that ended while someone read the recipe rang nothing, and the push was shown silently because a page was visible.
- **The service worker always shows a notification for a push** (a push that shows nothing can get the subscription revoked), silently if the visible page is already ringing, under a stable `tag` so local and pushed notifications coalesce.
- **A silent notification carries no vibration pattern.** Chromium refuses both together ("Silent notifications must not specify vibration patterns"). Until 2026-12-05 that refusal sent every notification raised while the page was on screen through the bare fallback: not silent, so it sounded over the song, and without the data a tap is handled by. The fallback below it is for options a browser rejects; it must stay the exception. If `showNotification` ever rejects again, fix the options.
- **Health checks name `127.0.0.1`, not `localhost`.** The servers bind IPv4 only; busybox `wget` takes whichever address the resolver returns first, and when that is `::1` a healthy container reads as unhealthy.

## VAPID keys

`VAPID_PUBLIC_KEY` is a 65-byte uncompressed P-256 point and `VAPID_PRIVATE_KEY` is the **raw 32-byte scalar**, both base64url — exactly what web-push's `Buffer.from(privateKey, "base64url")` expects.

- Generate with `node scripts/vapid-keys.mjs .env`. It **proves** the pair before writing: the scalar derives to the point, and a real web-push VAPID header verifies under the public key.
- Prove an existing pair with `node scripts/vapid-keys.mjs --verify .env`.
- The backend runs the same check at boot and refuses to start on a bad pair.
- **Never slice a private scalar off the tail of a PKCS#8/DER export.** On current Node that export ends with the *public* key. A pair made that way has perfect-looking shapes and signs nothing; it 403'd every push in production for an hour on 2026-12-03.
- Rotating the pair invalidates every existing subscription; clients resubscribe on their next visit.
- Production keys live in the `cn` repo, age-encrypted (`secrets/chex-mix-timer-env.age`). Rotating is a `cn` PR, and Chad's to review.

## Coding Style & Naming Conventions

- Language: TypeScript + React 19. ES modules; the server is ESM on Node 22.
- Linting: ESLint with `typescript-eslint`, React Hooks, and Vite refresh rules. `npm run lint` passes with zero problems — keep it so.
- Components: PascalCase filenames. Hooks/utilities: camelCase; hooks start with `use`.
- Styling: Tailwind + daisyUI. Prefer utility classes over custom CSS; keep globals in `src/index.css`/`App.css`.
- Do not add `any`; narrow `unknown` instead. Express error handlers keep their four parameters (comment the unused one).
- When a comment explains *why* a seemingly odd thing is necessary, keep it and keep it true. Most of them are there because the obvious version failed somewhere real.

## Testing Guidelines

- Server: extend `server/test/integration.test.mjs`. It runs the real server process against Redis and a local fake push service and decodes each recorded push the way a browser would. Prefer a new `check(...)` subtest over a new file. A second fake stands in for Apple's push service: the server is started with `APPLE_PUSH_ORIGIN` pointing at it, which is what makes the server treat those endpoints as Apple's.
- Client: no component test framework yet. For behaviour, add a `check(...)` to `e2e/smoke.mjs`.
- In the browser suite, read a notification and what it carries in ONE `evaluate` (the `readUntil` helper). Seeing the list in one step and reading it in another lost a race on a slow runner, and a `waitForFunction` whose async predicate returns an object hands back a handle that reads as `undefined` on Playwright 1.59. Both blocked releases on 2026-12-05. To wait for an element to leave the screen, wait for it to be `detached`; counting it catches it mid fade-out. Headless Chromium cannot talk to a real push service, so the suite stubs `PushManager` and models the autoplay rule (no media until a user gesture) explicitly.
- The browser suite is the only thing that exercises the real client bundle against the real server; it is what caught the client posting to `/api/api/…`. Do not skip it for a change anywhere under `src/`.
- `npm run lint`, `npm run build`, `npm run server:test` and `npm run e2e` all run in CI on every PR.

## Commit & Pull Request Guidelines

- Commits: Conventional Commits (`feat:`, `fix:`, `chore:`, `docs:`, `build:`, `refactor:`). Imperative, concise subjects. Say *what failed and why this fixes it* — those messages are how the next agent avoids undoing a hard-won rule.
- PRs: summary, what user-visible behaviour changed, and how it was verified. State plainly what could not be tested.
- Bump `version` in `package.json` for anything a user would notice; the app shows it in Settings.
- Update this file when a command, a rule or a working method changes.

## Security & Configuration Tips

- Secrets come from the environment (`REDIS_URL`, `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`). Never commit a real pair. `.env` is gitignored.
- The scheduling API is public and unauthenticated by design: it can only push to a subscription the caller already holds. It is rate-limited per IP and validates payload shape and size; keep it that way.
- `public/` is served as-is; make sure you have rights to media there.
- `server/test/fixtures/` holds a throwaway self-signed certificate for the fake push service — a public test fixture, not a secret.
- If a secret ever does reach this public repo, removing the file is not enough: it stays in history, in pull-request refs and in Actions caches. Rewrite, then ask GitHub Support to purge, and change the secret.
