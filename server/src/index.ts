// Chex Mix Timer — API + push scheduler
//
// One job: deliver each visitor's round alarm as a Web Push notification.
//
// Model (unchanged): no subscription registry. Every client POSTs its own
// subscription plus the moment the round ends; BullMQ holds one delayed job
// per endpoint that signs and sends the push. Nothing here identifies a
// person — an endpoint is an opaque browser-issued URL.
//
// Reliability rules this file exists to enforce (each one was a real
// failure of the first version):
//
//  1. A job id is unique per schedule. The old code keyed jobs by endpoint
//     and relied on BullMQ "replacing" — it doesn't; add() is a silent no-op
//     when the id exists, so any still-running push cancelled the NEXT
//     round's alert. Replacement is now explicit: a per-endpoint record of
//     the current job id, and a worker that no-ops any job that is not the
//     current one (so a job that cannot be removed cannot do harm either).
//  2. Sends are bounded. The worker ran at concurrency 1 with no timeout,
//     so one hung endpoint stalled everyone behind it — and at a party
//     every timer ends at the same minute. Now: 20 in flight, 10s socket
//     timeout, 15s hard cap.
//  3. Transient failures retry (429 / 5xx / network); permanent ones do
//     not. A 4xx that means "this subscription is gone" marks the endpoint
//     dead, and the next request from that client is told to resubscribe.
//     (VAPID keys were regenerated for the 2026-12 relaunch; every
//     subscription issued under the old key fails this way and self-heals.)
//  4. Nothing fails silently toward the client: scheduling answers 503 when
//     the queue is unavailable and 409 when a resubscribe is needed, and
//     the client surfaces both.
//  5. Apple's push service is stricter than Google's, and says so with a
//     `reason` that belongs in the log. It gets no Topic header (it refused
//     the one a round was sent with), and its 400s are read as the bad
//     requests they are, not as dead subscriptions.
//
// Old clients keep working: /api/scheduleNext and /api/cancel keep their
// request and response shapes (new fields are additive).

import express, {
  type NextFunction,
  type Request,
  type Response,
} from "express";
import rateLimit from "express-rate-limit";
import cors from "cors";
import crypto from "node:crypto";
import Redis from "ioredis";
import { Queue, QueueEvents, Worker, type Job, type JobsOptions } from "bullmq";
import webPush, { type PushSubscription, type RequestOptions } from "web-push";
import { z } from "zod";

// ── Config ────────────────────────────────────────────────────────

function intFromEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}

const PORT = intFromEnv("PORT", 8080);
const REDIS_URL = process.env.REDIS_URL ?? "";
const VAPID_PUBLIC_KEY = process.env.VAPID_PUBLIC_KEY ?? "";
const VAPID_PRIVATE_KEY = process.env.VAPID_PRIVATE_KEY ?? "";
// Contact for the push services; VAPID requires a mailto: or https: subject.
const VAPID_SUBJECT =
  process.env.VAPID_SUBJECT ?? "mailto:chaddouglasrussell+chexmix@gmail.com";

// How long a push service holds a message for an unreachable device. The
// old value (180s) meant a phone dozing for three minutes never saw the
// alert. An hour covers a round plus plenty of slack without delivering
// genuinely stale "round over" notifications hours later.
const PUSH_TTL_SECONDS = intFromEnv("PUSH_TTL_SECONDS", 3600);
// Farthest-ahead a client may schedule. Bounds queue growth on a public,
// unauthenticated endpoint (four 15-minute rounds need one hour).
const MAX_SCHEDULE_AHEAD_MS = intFromEnv("MAX_SCHEDULE_AHEAD_MS", 24 * 3600_000);
const SEND_SOCKET_TIMEOUT_MS = intFromEnv("SEND_SOCKET_TIMEOUT_MS", 10_000);
const SEND_HARD_TIMEOUT_MS = SEND_SOCKET_TIMEOUT_MS + 5_000;
const SEND_ATTEMPTS = intFromEnv("SEND_ATTEMPTS", 3);
const SEND_BACKOFF_MS = intFromEnv("SEND_BACKOFF_MS", 3_000);
const WORKER_CONCURRENCY = intFromEnv("WORKER_CONCURRENCY", 20);
const JOBS_PER_MINUTE = intFromEnv("JOBS_PER_MINUTE", 120);
const DEAD_ENDPOINT_TTL_SECONDS = 30 * 24 * 3600;
const DRAIN_TIMEOUT_MS = intFromEnv("DRAIN_TIMEOUT_MS", 5_000);

// Apple's web push service. Endpoints on this origin get two
// accommodations in sendPush, each learned from a real failure on
// 2026-12-04. APPLE_PUSH_ORIGIN lets the test suite stand a fake in for it.
const APPLE_PUSH_ORIGIN = (
  process.env.APPLE_PUSH_ORIGIN ?? "https://web.push.apple.com"
).toLowerCase();
const isApplePush = (endpoint: string): boolean => {
  try {
    return new URL(endpoint).origin.toLowerCase() === APPLE_PUSH_ORIGIN;
  } catch {
    return false;
  }
};

const QUEUE_NAME = "chexmix-push";

// A mismatched VAPID pair is the worst silent failure this service has:
// every push is rejected 403, the scheduler concludes every subscription
// is dead, and every client is told to resubscribe forever. Refuse to
// start instead. (Also catches a truncated or wrongly-encoded key.)
//
// The one check that matters is the same one the push service makes,
// indirectly: can this scalar produce signatures the advertised point
// verifies? web-push consumes the private key as exactly a raw scalar
// fed to an ECDH object, so derive the point from it and compare bytes.
// Nothing weaker will do — a pair with the right *shape* but the wrong
// value shipped once (2026-12-03) and 403'd every push for an hour.
function assertVapidPairMatches(publicKey: string, privateKey: string): void {
  const point = Buffer.from(publicKey, "base64url");
  const scalar = Buffer.from(privateKey, "base64url");
  if (point.length !== 65 || point[0] !== 4) {
    throw new Error("VAPID_PUBLIC_KEY must be a 65-byte uncompressed P-256 point");
  }
  if (scalar.length !== 32) {
    throw new Error("VAPID_PRIVATE_KEY must be a 32-byte scalar");
  }
  const ecdh = crypto.createECDH("prime256v1");
  try {
    ecdh.setPrivateKey(scalar);
  } catch {
    throw new Error("VAPID_PRIVATE_KEY is not a valid P-256 scalar");
  }
  if (!ecdh.getPublicKey().equals(point)) {
    throw new Error("VAPID_PUBLIC_KEY does not belong to VAPID_PRIVATE_KEY");
  }
}

const hasRedis = REDIS_URL.length > 0;
const hasVapid = VAPID_PUBLIC_KEY.length > 0 && VAPID_PRIVATE_KEY.length > 0;
const pushEnabled = hasRedis && hasVapid;

if (!hasVapid) {
  console.warn("[chexmix] VAPID keys not set; push scheduling is disabled.");
} else {
  assertVapidPairMatches(VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);
  webPush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);
  // Full dry run (encrypt + sign, nothing sent) so a broken configuration
  // fails here, at boot, instead of per-send later.
  const probe = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const probePublic = probe.publicKey
    .export({ type: "spki", format: "der" })
    .subarray(-65)
    .toString("base64url");
  webPush.generateRequestDetails(
    {
      endpoint: "https://push.invalid/self-check",
      keys: { p256dh: probePublic, auth: "a".repeat(22) },
    },
    "{}",
  );
}

// A flapping Redis would otherwise log the same connection error every
// few seconds forever. One line per source per 10s is plenty.
const lastWarned = new Map<string, number>();
function warnThrottled(source: string, message: string): void {
  const now = Date.now();
  const last = lastWarned.get(source) ?? 0;
  if (now - last < 10_000) return;
  lastWarned.set(source, now);
  console.error(`[chexmix] ${source}: ${message}`);
}

// ── Types ─────────────────────────────────────────────────────────

type PushJob = {
  kind: "alarm" | "test";
  endpointKey: string;
  subscription: PushSubscription;
  payload: { title: string; body: string; kind?: "test" };
};

// Everything a handler needs once Redis is reachable.
type Live = {
  queue: NonNullable<typeof pushQueue>;
  state: Redis;
};

const schedKey = (endpointKey: string) => `chexmix:sched:${endpointKey}`;
const deadKey = (endpointKey: string) => `chexmix:dead:${endpointKey}`;

const endpointKey = (endpoint: string) =>
  crypto.createHash("sha1").update(endpoint).digest("hex");

const currentAlarmJob = (state: Redis, key: string) =>
  state.hget(schedKey(key), "jobId");

const isDead = async (state: Redis, key: string) =>
  (await state.exists(deadKey(key))) > 0;

const randomId = (prefix: string, key: string) =>
  `${prefix}:${key}:${crypto.randomBytes(6).toString("hex")}`;

// ── Redis + queue ─────────────────────────────────────────────────

// Dedicated client for the scheduler's own keys. Unlike BullMQ's
// connections (which retry forever, correctly, for a background worker)
// this one gives up quickly so an HTTP handler can answer 503 instead of
// hanging on a dead Redis.
const state = hasRedis
  ? new Redis(REDIS_URL, { maxRetriesPerRequest: 2, connectTimeout: 5_000 })
  : null;
state?.on("error", (err) => warnThrottled("redis", err.message));

// Each component opens its own connection (BullMQ never shares them).
const pushQueue = hasRedis
  ? new Queue<PushJob>(QUEUE_NAME, { connection: { url: REDIS_URL } })
  : null;
const queueEvents = hasRedis
  ? new QueueEvents(QUEUE_NAME, { connection: { url: REDIS_URL } })
  : null;

// ── Sending ───────────────────────────────────────────────────────

class TransientPushError extends Error {}
class PermanentPushError extends Error {}

/** Why the push service refused, when it said so (Apple: `{"reason":"…"}`). */
function pushReason(err: unknown): string {
  const body = (err as { body?: unknown }).body;
  if (typeof body !== "string") return "";
  try {
    const reason = (JSON.parse(body) as { reason?: unknown }).reason;
    return typeof reason === "string" ? reason : "";
  } catch {
    return ""; // plain text or HTML: nothing named to quote
  }
}

function withTimeout<T>(ms: number, run: () => Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new TransientPushError(`send exceeded ${ms}ms`)),
      ms,
    );
    run().then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

/**
 * One signed push. Throws TransientPushError when a retry could help,
 * PermanentPushError when it cannot.
 */
async function sendPush(
  job: PushJob,
  log: (message: string) => void,
  fail: (message: string) => void,
): Promise<void> {
  const apple = isApplePush(job.subscription.endpoint);
  const options: RequestOptions = {
    TTL: PUSH_TTL_SECONDS,
    timeout: SEND_SOCKET_TIMEOUT_MS,
    // Timely delivery on dozing phones (FCM/APNs high priority).
    urgency: "high",
    // Same-topic messages replace each other at the push service, so a
    // retry never stacks duplicate notifications. Not to Apple: its service
    // refused `alarm`, the Topic a round is sent with, on every real round
    // of 2026-12-04 while `test` (a test alert's) passed, so no iPhone was
    // woken at the end of a round. The header is optional there, and the
    // service worker already collapses duplicate notifications under one
    // tag, so Apple is sent none.
    ...(apple ? {} : { topic: job.kind === "alarm" ? "alarm" : "test" }),
  };

  try {
    await withTimeout(SEND_HARD_TIMEOUT_MS, () =>
      webPush.sendNotification(
        job.subscription,
        JSON.stringify(job.payload),
        options,
      ),
    );
  } catch (err) {
    const status = (err as { statusCode?: number }).statusCode;
    const reason = pushReason(err);
    const detail = `${String(status ?? (err as Error).message ?? err)}${reason ? ` ${reason}` : ""}`;

    // Elsewhere a 400 means the subscription is no longer honoured. From
    // Apple it is a malformed request (BadTtl, BadWebPushTopic, …) and says
    // nothing about the subscription: reading it as "gone" there told every
    // iPhone to resubscribe after each round and hid the real fault for an
    // evening. Expired and revoked are 404 and 410 everywhere; 403 is what
    // a subscription made under another VAPID key gets.
    const gone =
      status === 403 || status === 404 || status === 410 || (status === 400 && !apple);
    if (gone) {
      // Remember it so the client's next request is told to resubscribe.
      await state
        ?.set(deadKey(job.endpointKey), String(status), "EX", DEAD_ENDPOINT_TTL_SECONDS)
        .catch(() => undefined);
      log(`subscription rejected as gone (${detail})`);
      throw new PermanentPushError(detail);
    }
    // 429 (the service is rate-limiting us — normal when every timer in
    // the room ends at once) and 408 are "try again", not "give up".
    if (status === 429 || status === 408) {
      log(`push service asked us to back off (${detail})`);
      throw new TransientPushError(detail);
    }
    if (status !== undefined && status >= 400 && status < 500) {
      // Ours to fix, and the one outcome the person waiting on an alarm
      // never hears about, so it is said loudly and with the service's
      // own reason.
      fail(`push rejected for good (${detail}). The request is wrong, not the subscription.`);
      throw new PermanentPushError(detail);
    }
    log(`push failed, will retry (${detail})`);
    throw new TransientPushError(detail);
  }
}

const worker = hasRedis
  ? new Worker<PushJob>(
      QUEUE_NAME,
      async (job: Job<PushJob>) => {
        const data = job.data;
        if (!state) return;
        const prefix = `[chexmix] job ${job.id} (attempt ${job.attemptsMade + 1}): `;
        const log = (message: string) => console.log(prefix + message);
        // For outcomes the person waiting on the alarm never hears about.
        const fail = (message: string) => console.error(prefix + message);

        if (data.kind === "alarm") {
          // Superseded or cancelled while we waited our turn? Then this
          // job has nothing left to say.
          const current = await currentAlarmJob(state, data.endpointKey);
          if (current !== job.id) {
            log("superseded, skipping");
            return;
          }
          if (await isDead(state, data.endpointKey)) {
            log("endpoint known gone, skipping");
            return;
          }
        }

        try {
          await sendPush(data, log, fail);
          log("delivered");
        } catch (err) {
          if (err instanceof TransientPushError) throw err; // BullMQ retries
          // Permanent: complete the job so it is not retried.
        }
      },
      { connection: { url: REDIS_URL }, concurrency: WORKER_CONCURRENCY },
    )
  : null;

worker?.on("error", (err) => warnThrottled("worker", err.message));
queueEvents?.on("failed", ({ jobId, failedReason }) => {
  console.error(`[chexmix] job ${jobId} FAILED for good: ${failedReason}`);
});

// ── HTTP ──────────────────────────────────────────────────────────

const app = express();
// Client IP sits two trusted hops to the right: the frontend's nginx (which
// appends the gateway's Nebula address) and the gateway Caddy itself.
// Anything a client writes into X-Forwarded-For lands further left and is
// never used.
app.set("trust proxy", 2);
app.use(cors());
app.use(express.json({ limit: "16kb" }));

// ── Validation ────────────────────────────────────────────────────

const subscriptionSchema = z.object({
  endpoint: z
    .string()
    .url()
    .max(4096)
    .refine((value) => value.startsWith("https://"), "endpoint must be https"),
  keys: z.object({
    p256dh: z.string().min(10).max(256),
    auth: z.string().min(5).max(64),
  }),
  expirationTime: z.number().int().nonnegative().nullish(),
});

const scheduleSchema = z.object({
  subscription: subscriptionSchema,
  atMs: z.number().int().nonnegative(),
  title: z.string().max(80).optional(),
  body: z.string().max(200).optional(),
});

const subscribeSchema = z.object({ subscription: subscriptionSchema });

const testSchema = z.object({
  subscription: subscriptionSchema,
  title: z.string().max(80).optional(),
  body: z.string().max(200).optional(),
});

function parseBody<T>(
  schema: z.ZodType<T>,
  req: Request,
  res: Response,
): T | null {
  const parsed = schema.safeParse(req.body);
  if (parsed.success) return parsed.data;
  res.status(400).json({
    ok: false,
    error: "invalid payload",
    details: parsed.error.issues.map((issue) => issue.message),
  });
  return null;
}

/** 503 before touching BullMQ: its connections buffer forever when Redis is away. */
function live(res: Response): Live | null {
  if (!pushEnabled || !pushQueue || !state || state.status !== "ready") {
    res.status(503).json({ ok: false, error: "push scheduling unavailable" });
    return null;
  }
  return { queue: pushQueue, state };
}

async function requireLiveSubscription(
  ctx: Live,
  key: string,
  res: Response,
): Promise<boolean> {
  if (!(await isDead(ctx.state, key))) return true;
  res.status(409).json({
    ok: false,
    error: "subscription is no longer valid; resubscribe and retry",
    resubscribe: true,
  });
  return false;
}

const trimmed = (value: string | undefined, fallback: string) =>
  (value ?? "").trim() || fallback;

// ── Routes ────────────────────────────────────────────────────────
//
// Read-only routes come first and sit OUTSIDE the rate limiter: a health
// monitor polling them must never eat into the budget of real users.

app.get("/api/health", (_req: Request, res: Response) => {
  const redisReady = state !== null && state.status === "ready";
  const body = {
    ok: redisReady && pushEnabled,
    redis: state?.status ?? "unconfigured",
    push: pushEnabled,
  };
  res.status(body.ok ? 200 : 503).json(body);
});

app.get("/api/vapidPublicKey", (_req: Request, res: Response) => {
  res.json({ publicKey: VAPID_PUBLIC_KEY });
});

// Everything below mutates the queue and is unauthenticated, so it is
// bounded per client IP.
app.use(
  "/api/",
  rateLimit({
    windowMs: 60_000,
    limit: JOBS_PER_MINUTE,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    // JSON like every other response from this API, not the default text.
    message: { ok: false, error: "too many requests; try again in a minute" },
  }),
);

// Lets a client learn whether its subscription is still honoured.
app.post("/api/subscribe", async (req: Request, res: Response, next: NextFunction) => {
  const body = parseBody(subscribeSchema, req, res);
  if (!body) return;
  const ctx = live(res);
  if (!ctx) return;
  try {
    const key = endpointKey(body.subscription.endpoint);
    res.json({ ok: true, resubscribe: await isDead(ctx.state, key) });
  } catch (err) {
    next(err);
  }
});

app.post(
  "/api/scheduleNext",
  async (req: Request, res: Response, next: NextFunction) => {
    const body = parseBody(scheduleSchema, req, res);
    if (!body) return;
    const ctx = live(res);
    if (!ctx) return;

    const key = endpointKey(body.subscription.endpoint);
    const delay = body.atMs - Date.now();
    if (delay < -60_000 || delay > MAX_SCHEDULE_AHEAD_MS) {
      res.status(400).json({ ok: false, error: "atMs out of range" });
      return;
    }
    if (!(await requireLiveSubscription(ctx, key, res))) return;

    const jobId = randomId("alarm", key);
    const opts: JobsOptions = {
      jobId,
      delay: Math.max(0, delay),
      attempts: SEND_ATTEMPTS,
      backoff: { type: "exponential", delay: SEND_BACKOFF_MS },
      removeOnComplete: true,
      removeOnFail: true,
    };
    const job: PushJob = {
      kind: "alarm",
      endpointKey: key,
      subscription: body.subscription,
      payload: {
        title: trimmed(body.title, "Time to mix!"),
        body: (body.body ?? "").trim(),
      },
    };

    try {
      // 1. Forget the previous job first: if it fires right now, the
      //    worker finds no current id and skips it.
      const previous = await currentAlarmJob(ctx.state, key);
      await ctx.state.del(schedKey(key));
      // 2. Enqueue the new one, then publish its id as "the" alarm.
      await ctx.queue.add("push", job, opts);
      await ctx.state.hset(schedKey(key), "jobId", jobId, "atMs", String(body.atMs));
      await ctx.state.expire(
        schedKey(key),
        Math.ceil((Math.max(0, delay) + PUSH_TTL_SECONDS * 1000) / 1000) + 86_400,
      );
      // 3. Best-effort cleanup of the old job. A locked (in-flight) job
      //    stays until it finishes; the token check makes it a no-op.
      if (previous) await ctx.queue.remove(previous).catch(() => undefined);
    } catch (err) {
      next(err);
      return;
    }

    res.json({ ok: true, scheduledInMs: Math.max(0, Math.round(delay)), jobId });
  },
);

app.post("/api/cancel", async (req: Request, res: Response, next: NextFunction) => {
  const body = parseBody(subscribeSchema, req, res);
  if (!body) return;
  const ctx = live(res);
  if (!ctx) return;
  try {
    const key = endpointKey(body.subscription.endpoint);
    const current = await currentAlarmJob(ctx.state, key);
    await ctx.state.del(schedKey(key));
    if (current) await ctx.queue.remove(current).catch(() => undefined);
  } catch (err) {
    next(err);
    return;
  }
  res.json({ ok: true });
});

// Immediate end-to-end alert: same signing, same worker, separate job
// namespace, never touches a running round's alarm.
app.post("/api/test", async (req: Request, res: Response, next: NextFunction) => {
  const body = parseBody(testSchema, req, res);
  if (!body) return;
  const ctx = live(res);
  if (!ctx) return;

  const key = endpointKey(body.subscription.endpoint);
  if (!(await requireLiveSubscription(ctx, key, res))) return;

  try {
    await ctx.queue.add(
      "push",
      {
        kind: "test",
        endpointKey: key,
        subscription: body.subscription,
        payload: {
          title: trimmed(body.title, "Chex Mix: test alert"),
          body: trimmed(body.body, "Alerts work on this device."),
          kind: "test",
        },
      } satisfies PushJob,
      {
        jobId: randomId("test", key),
        attempts: SEND_ATTEMPTS,
        backoff: { type: "exponential", delay: Math.min(SEND_BACKOFF_MS, 1_000) },
        removeOnComplete: true,
        removeOnFail: true,
      },
    );
  } catch (err) {
    next(err);
    return;
  }
  res.json({ ok: true });
});

app.use((req: Request, res: Response) => {
  void req;
  res.status(404).json({ ok: false, error: "Not Found" });
});

// Express recognises an error handler by its arity, so the fourth
// parameter is required even though it is not used.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  console.error("[chexmix] request failed:", err.message);
  res.status(500).json({ ok: false, error: "internal error" });
});

// ── Lifecycle ─────────────────────────────────────────────────────

const server = app.listen(PORT, "0.0.0.0", () => {
  console.log(
    `[chexmix] listening on :${PORT} — push ${pushEnabled ? "enabled" : "DISABLED"}, ` +
      `redis ${state?.status ?? "unconfigured"}, ttl ${PUSH_TTL_SECONDS}s, ` +
      `concurrency ${WORKER_CONCURRENCY}`,
  );
});

let stopping = false;
async function stop(signal: string) {
  if (stopping) return;
  stopping = true;
  console.log(`[chexmix] ${signal} — draining`);
  server.close();
  // BullMQ's close() waits for Redis; if Redis is gone that wait never
  // ends, so bound it. An in-flight push that loses this race is simply
  // re-delivered after the restart (jobs live in Redis).
  const drain = Promise.allSettled([
    worker?.close(),
    queueEvents?.close(),
    pushQueue?.close(),
    state?.quit(),
  ]);
  const timer = setTimeout(() => {
    console.error(`[chexmix] drain exceeded ${DRAIN_TIMEOUT_MS}ms, exiting anyway`);
    process.exit(0);
  }, DRAIN_TIMEOUT_MS);
  await drain;
  clearTimeout(timer);
  process.exit(0);
}

process.on("SIGTERM", () => void stop("SIGTERM"));
process.on("SIGINT", () => void stop("SIGINT"));
