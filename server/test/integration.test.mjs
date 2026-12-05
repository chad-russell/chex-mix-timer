// End-to-end test of the push scheduler.
//
//   npm run server:test        (builds the server first)
//
// Runs the real server process against a real Redis and a local fake push
// service that records every delivery, then decrypts each recorded push
// the way a browser's service worker would (RFC 8291 via http_ece, the
// reference encoder web-push itself uses).
//
// Redis must be reachable at REDIS_TEST_URL (default
// redis://127.0.0.1:6379). The database is FLUSHALLed, so point it at a
// throwaway instance:
//
//   podman run --rm -d -p 127.0.0.1:6399:6379 docker.io/library/redis:7-alpine
//   REDIS_TEST_URL=redis://127.0.0.1:6399 npm run server:test
//
// The fake push service presents a committed self-signed certificate
// (fixtures/, a public test fixture, not a secret). The server under test
// runs with NODE_TLS_REJECT_UNAUTHORIZED=0 in order to talk to it. Nothing
// leaves the machine.

import { test } from "node:test";
import assert from "node:assert/strict";
import https from "node:https";
import net from "node:net";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import Redis from "ioredis";

const here = fileURLToPath(new URL(".", import.meta.url));
const root = fileURLToPath(new URL("../../", import.meta.url));
// http_ece is web-push's own encoder; its decrypt is the reference decoder.
const ece = createRequire(createRequire(import.meta.url).resolve("web-push"))("http_ece");

const REDIS_URL = process.env.REDIS_TEST_URL ?? "redis://127.0.0.1:6379";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(check, { timeout = 10_000, interval = 50, label = "condition" } = {}) {
  const deadline = Date.now() + timeout;
  for (;;) {
    // A check that throws (connection refused while a process boots) is
    // "not yet", not a failure.
    const value = await Promise.resolve().then(check).catch(() => undefined);
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await sleep(interval);
  }
}

const freePort = async () => {
  const srv = net.createServer();
  srv.listen(0, "127.0.0.1");
  await once(srv, "listening");
  const { port } = srv.address();
  srv.close();
  return port;
};

// Same construction as scripts/vapid-keys.mjs: the raw 32-byte scalar and
// the uncompressed 65-byte point, straight from ECDH.
function generateVapid() {
  const ecdh = crypto.createECDH("prime256v1");
  ecdh.generateKeys();
  return {
    publicKey: ecdh.getPublicKey().toString("base64url"),
    privateKey: ecdh.getPrivateKey().toString("base64url"),
  };
}

// How NOT to do it — the 2026-12-03 incident, kept as a fixture. A PKCS#8
// DER export ends with the PUBLIC key on current Node, so its last 32
// bytes are a coordinate of the public point, not the private scalar.
// The shapes look perfect (87 and 43 chars); the value is garbage.
function generateVapidTheWrongWay() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  return {
    publicKey: publicKey.export({ type: "spki", format: "der" }).subarray(-65).toString("base64url"),
    privateKey: privateKey.export({ type: "pkcs8", format: "der" }).subarray(-32).toString("base64url"),
  };
}

// The check a push service performs on the Authorization header.
function vapidSignatureVerifies(headers) {
  const auth = headers.authorization;
  if (typeof auth !== "string" || !auth.startsWith("vapid ")) return false;
  const params = Object.fromEntries(
    auth.slice("vapid ".length).split(",").map((kv) => kv.split("=").map((part) => part.trim())),
  );
  const point = Buffer.from(params.k ?? "", "base64url");
  if (point.length !== 65) return false;
  const key = crypto.createPublicKey({
    key: {
      kty: "EC",
      crv: "P-256",
      x: point.subarray(1, 33).toString("base64url"),
      y: point.subarray(33).toString("base64url"),
    },
    format: "jwk",
  });
  const [header, payload, signature] = String(params.t).split(".");
  return crypto.verify(
    "sha256",
    Buffer.from(`${header}.${payload}`),
    { key, dsaEncoding: "ieee-p1363" },
    Buffer.from(signature, "base64url"),
  );
}

// A stand-in for one browser: holds the private half of the p256dh key so
// recorded pushes can be decrypted with it.
function makeBrowser(fakePort, path) {
  const ecdh = crypto.createECDH("prime256v1");
  ecdh.generateKeys();
  const auth = crypto.randomBytes(16).toString("base64url");
  return {
    ecdh,
    auth,
    path,
    subscription: {
      endpoint: `https://127.0.0.1:${fakePort}${path}`,
      keys: { p256dh: ecdh.getPublicKey().toString("base64url"), auth },
    },
  };
}

// What the push service does with each subscription's endpoint.
//
//   /ok       always accepts
//   /flaky    503 once, then accepts              → must be retried
//   /limited  always 429                          → retries, then gives up
//   /gone     410 (subscription expired)          → dead, no retry
//   /forbid   403 (e.g. other VAPID key)          → dead, no retry
//   /badrequest  400 with Apple's {"reason":…}    → see the Apple subtests
//   /hang     never answers the first attempt     → must not block others
async function startFakePushService() {
  const deliveries = [];
  const attempts = new Map();
  const held = [];
  const server = https.createServer(
    {
      key: readFileSync(new URL("fixtures/fake-push-service.key.pem", import.meta.url)),
      cert: readFileSync(new URL("fixtures/fake-push-service.cert.pem", import.meta.url)),
    },
    (req, res) => {
      const chunks = [];
      req.on("data", (chunk) => chunks.push(chunk));
      req.on("end", () => {
        const path = new URL(req.url, "https://localhost").pathname;
        const attempt = (attempts.get(path) ?? 0) + 1;
        attempts.set(path, attempt);
        deliveries.push({
          path,
          attempt,
          headers: req.headers,
          body: Buffer.concat(chunks),
          at: Date.now(),
        });
        if (path === "/hang" && attempt === 1) {
          held.push(res);
          return;
        }
        if (path === "/flaky" && attempt === 1) return void res.writeHead(503).end();
        if (path === "/limited") return void res.writeHead(429, { "retry-after": "1" }).end();
        if (path === "/gone") return void res.writeHead(410).end();
        if (path === "/forbid") return void res.writeHead(403).end();
        if (path === "/badrequest") {
          return void res
            .writeHead(400, { "content-type": "application/json" })
            .end('{"reason":"BadWebPushTopic"}');
        }
        res.writeHead(201).end();
      });
    },
  );
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    port: server.address().port,
    deliveries,
    to: (path) => deliveries.filter((d) => d.path === path),
    attempts: (path) => attempts.get(path) ?? 0,
    close: () =>
      new Promise((resolve) => {
        for (const res of held) res.destroy();
        server.closeAllConnections();
        server.close(resolve);
      }),
  };
}

// Decode a recorded push exactly as the browser would.
function decode(record, browser) {
  const plain = ece.decrypt(record.body, {
    version: "aes128gcm",
    privateKey: browser.ecdh,
    authSecret: browser.auth,
  });
  return JSON.parse(plain.toString("utf8"));
}

function decodeJwt(token) {
  const payload = token.split(".")[1];
  return JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
}

function startServer({ vapid, port, env = {} }) {
  const child = spawn(
    process.execPath,
    [fileURLToPath(new URL("../dist/index.js", import.meta.url))],
    {
      cwd: root,
      env: {
        ...process.env,
        NODE_TLS_REJECT_UNAUTHORIZED: "0",
        PORT: String(port),
        REDIS_URL,
        VAPID_PUBLIC_KEY: vapid.publicKey,
        VAPID_PRIVATE_KEY: vapid.privateKey,
        JOBS_PER_MINUTE: "10000",
        // Tight bounds keep the failure-path tests quick.
        SEND_SOCKET_TIMEOUT_MS: "2500",
        SEND_BACKOFF_MS: "400",
        ...env,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const logs = [];
  for (const stream of [child.stdout, child.stderr]) {
    stream.on("data", (chunk) => logs.push(String(chunk)));
  }
  const exited = once(child, "exit");
  return {
    port,
    child,
    exited,
    logs,
    url: (path) => `http://127.0.0.1:${port}${path}`,
    async stop(signal = "SIGTERM") {
      if (child.exitCode !== null || child.signalCode !== null) return;
      child.kill(signal);
      await Promise.race([exited, sleep(10_000)]);
    },
  };
}

async function post(server, path, body) {
  const res = await fetch(server.url(path), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  const json = res.headers.get("content-type")?.includes("json");
  return { status: res.status, body: json ? JSON.parse(text) : text };
}

const at = (msFromNow) => Date.now() + msFromNow;
const alarmFor = (browser, atMs, title = "Time to mix!", round = 1) => ({
  subscription: browser.subscription,
  atMs,
  title,
  body: `Round ${round} finished`,
});

test("push scheduler", { timeout: 180_000 }, async (t) => {
  const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: 1 });
  await redis.ping();
  await redis.flushall();

  const fake = await startFakePushService();
  // A second push service standing in for Apple's. It behaves the same; the
  // server is told (APPLE_PUSH_ORIGIN) that this origin needs the treatment
  // Apple's service gets.
  const apple = await startFakePushService();
  const vapid = generateVapid();
  const env = { APPLE_PUSH_ORIGIN: `https://127.0.0.1:${apple.port}` };
  let server = startServer({ vapid, port: await freePort(), env });
  const ok = makeBrowser(fake.port, "/ok");

  t.after(async () => {
    await server.stop();
    await fake.close();
    await apple.close();
    await redis.flushall();
    redis.disconnect();
  });

  // Surface the server's own log lines with any failing subtest: the
  // interesting evidence for a scheduler bug is usually in there.
  const check = async (name, fn) =>
    t.test(name, async () => {
      const from = server.logs.length;
      try {
        await fn();
      } catch (err) {
        err.message += `\n--- server log ---\n${server.logs.slice(from).join("")}`;
        throw err;
      }
    });

  await check("comes up healthy and advertises its VAPID key", async () => {
    const health = await waitFor(
      async () => ((await fetch(server.url("/api/health"))).status === 200 ? true : false),
      { timeout: 20_000, label: "health" },
    );
    assert.ok(health);
    const { publicKey } = await (await fetch(server.url("/api/vapidPublicKey"))).json();
    assert.equal(publicKey, vapid.publicKey);
    const state = await (await fetch(server.url("/api/health"))).json();
    assert.deepEqual(state, { ok: true, redis: "ready", push: true });
  });

  let delivered;
  await check("delivers a scheduled alarm as a valid signed push", async () => {
    const scheduled = await post(server, "/api/scheduleNext", alarmFor(ok, at(700)));
    assert.equal(scheduled.status, 200);
    assert.equal(scheduled.body.ok, true);
    assert.match(scheduled.body.jobId, /^alarm:/);
    assert.ok(scheduled.body.scheduledInMs > 0);

    delivered = await waitFor(() => fake.to("/ok")[0], { label: "first delivery" });
    assert.ok(delivered.at - Date.now() < 1_500, "delivered at the scheduled time");

    // The delivery contract with the browser / push service.
    assert.equal(delivered.headers["content-encoding"], "aes128gcm");
    assert.equal(delivered.headers.ttl, "3600", "held for an hour, not 180s");
    assert.equal(delivered.headers.urgency, "high");
    assert.equal(delivered.headers.topic, "alarm");
    const auth = delivered.headers.authorization;
    assert.match(auth, /^vapid /);
    // Not just present and well-formed: verifiable under the advertised
    // key. A pair that only looks right fails right here.
    assert.ok(vapidSignatureVerifies(delivered.headers), "VAPID signature verifies");
    const params = Object.fromEntries(
      auth.slice("vapid ".length).split(",").map((kv) => kv.split("=").map((part) => part.trim())),
    );
    const claims = decodeJwt(params.t);
    assert.equal(params.k, vapid.publicKey, "signed with the advertised key");
    assert.equal(claims.sub, "mailto:chaddouglasrussell+chexmix@gmail.com");
    assert.ok(claims.exp > Date.now() / 1000, "token not expired");
    assert.equal(
      claims.aud.toLowerCase(),
      new URL(ok.subscription.endpoint).origin.toLowerCase(),
      "audience is the push service origin",
    );

    // And the payload decrypts, with a browser, to what the client sent.
    assert.deepEqual(decode(delivered, ok), {
      title: "Time to mix!",
      body: "Round 1 finished",
    });
  });

  await check("rescheduling replaces the pending alarm instead of being dropped", async () => {
    // The old server keyed jobs by endpoint: the second request was a
    // silent no-op and the alarm fired at the WRONG time (6s, not 0.8s).
    await post(server, "/api/scheduleNext", alarmFor(ok, at(6_000), "Stale", 9));
    await post(server, "/api/scheduleNext", alarmFor(ok, at(800), "Fresh", 1));
    const second = await waitFor(() => fake.to("/ok")[1], { label: "replaced alarm" });
    assert.deepEqual(decode(second, ok), { title: "Fresh", body: "Round 1 finished" });
    await sleep(6_500);
    assert.equal(fake.to("/ok").length, 2, "the superseded job never fired");
  });

  await check("cancel removes the pending alarm", async () => {
    const before = fake.to("/ok").length;
    await post(server, "/api/scheduleNext", alarmFor(ok, at(900)));
    const cancelled = await post(server, "/api/cancel", { subscription: ok.subscription });
    assert.deepEqual(cancelled, { status: 200, body: { ok: true } });
    await sleep(1_800);
    assert.equal(fake.to("/ok").length, before, "nothing delivered after cancel");
  });

  await check("a test alert is immediate and leaves a running alarm alone", async () => {
    await post(server, "/api/scheduleNext", alarmFor(ok, at(2_500), "Round", 2));
    const sent = await post(server, "/api/test", { subscription: ok.subscription });
    assert.deepEqual(sent, { status: 200, body: { ok: true } });
    const test = await waitFor(
      () => fake.to("/ok").find((d) => d.headers.topic === "test"),
      { label: "test alert" },
    );
    // `kind` is what the service worker keys the notification's tag on.
    assert.deepEqual(decode(test, ok), {
      title: "Chex Mix: test alert",
      body: "Alerts work on this device.",
      kind: "test",
    });
    const round = await waitFor(
      () => fake.to("/ok").find((d) => d.headers.topic === "alarm" && decode(d, ok).title === "Round"),
      { label: "round alarm" },
    );
    assert.ok(round.at - test.at > 1_500, "the alarm still fired at its own time");
  });

  await check("a subscription the push service revoked is reported back, not retried", async () => {
    const gone = makeBrowser(fake.port, "/gone");
    await post(server, "/api/scheduleNext", alarmFor(gone, at(200)));
    await waitFor(() => fake.to("/gone")[0], { label: "attempt on /gone" });
    await sleep(1_500);
    assert.equal(fake.attempts("/gone"), 1, "410 is permanent: no retry");

    const status = await post(server, "/api/subscribe", { subscription: gone.subscription });
    assert.deepEqual(status.body, { ok: true, resubscribe: true });
    const again = await post(server, "/api/scheduleNext", alarmFor(gone, at(500)));
    assert.equal(again.status, 409);
    assert.equal(again.body.resubscribe, true);
    const test = await post(server, "/api/test", { subscription: gone.subscription });
    assert.equal(test.status, 409);
    assert.equal(fake.attempts("/gone"), 1, "nothing else was sent to a dead endpoint");
  });

  await check("a 403 (other VAPID key) is treated the same as revoked", async () => {
    const forbid = makeBrowser(fake.port, "/forbid");
    await post(server, "/api/scheduleNext", alarmFor(forbid, at(200)));
    await waitFor(() => fake.to("/forbid")[0], { label: "attempt on /forbid" });
    const status = await post(server, "/api/subscribe", { subscription: forbid.subscription });
    assert.equal(status.body.resubscribe, true);
  });

  await check("sends Apple's push service no Topic header", async () => {
    // On 2026-12-04 Apple's service refused the round-end push with 400 on
    // every real round, while test alerts went through: `alarm`, the Topic
    // sent for a round, was the one header that differed from `test`.
    // Apple documents 400 BadWebPushTopic for a Topic it cannot accept. The
    // header is optional there, and the service worker already collapses
    // duplicate notifications under one tag, so Apple is sent none.
    const iphone = makeBrowser(apple.port, "/ok");
    const scheduled = await post(server, "/api/scheduleNext", alarmFor(iphone, at(300)));
    assert.equal(scheduled.status, 200);
    const alarm = await waitFor(() => apple.to("/ok")[0], { label: "delivery to Apple's service" });
    assert.equal(alarm.headers.topic, undefined);
    assert.deepEqual(decode(alarm, iphone), { title: "Time to mix!", body: "Round 1 finished" });
    // The rest of the contract with the push service is unchanged.
    assert.equal(alarm.headers["content-encoding"], "aes128gcm");
    assert.equal(alarm.headers.ttl, "3600");
    assert.equal(alarm.headers.urgency, "high");
    assert.ok(vapidSignatureVerifies(alarm.headers), "VAPID signature verifies");
    assert.equal(
      decodeJwt(alarm.headers.authorization.slice("vapid ".length).split(",")[0].slice(2)).aud,
      `https://127.0.0.1:${apple.port}`,
      "the token names the service the request went to",
    );

    await post(server, "/api/test", { subscription: iphone.subscription });
    const test = await waitFor(() => apple.to("/ok")[1], { label: "test alert to Apple's service" });
    assert.equal(test.headers.topic, undefined);
    assert.equal(decode(test, iphone).kind, "test");
  });

  await check("an Apple 400 is a bad request, not a dead subscription", async () => {
    // Apple answers a malformed request with 400 and a `reason`. Read as
    // "subscription gone" (as every other 400 is), that told each iPhone to
    // resubscribe after every round, and hid the real fault for an evening.
    const iphone = makeBrowser(apple.port, "/badrequest");
    const from = server.logs.length;
    const scheduled = await post(server, "/api/scheduleNext", alarmFor(iphone, at(300)));
    assert.equal(scheduled.status, 200);
    await waitFor(() => server.logs.slice(from).join("").includes("BadWebPushTopic"), {
      label: "the push service's reason in the server log",
    });
    await sleep(1_500);
    assert.equal(apple.attempts("/badrequest"), 1, "a request that is wrong is not retried");
    const status = await post(server, "/api/subscribe", { subscription: iphone.subscription });
    assert.equal(status.body.resubscribe, false, "the subscription was not blamed");
    const again = await post(server, "/api/scheduleNext", alarmFor(iphone, at(300)));
    assert.equal(again.status, 200, "and it can still schedule");
  });

  await check("a 400 from any other push service is still the subscription's fault", async () => {
    // The rule that predates the Apple case, unchanged.
    const revoked = makeBrowser(fake.port, "/badrequest");
    await post(server, "/api/scheduleNext", alarmFor(revoked, at(300)));
    await waitFor(
      async () => (await post(server, "/api/subscribe", { subscription: revoked.subscription })).body.resubscribe === true,
      { label: "marked as gone" },
    );
    await waitFor(() => fake.attempts("/badrequest") === 1, { label: "one attempt" });
    await sleep(1_500);
    assert.equal(fake.attempts("/badrequest"), 1, "not retried");
  });

  await check("a transient failure is retried until delivered", async () => {
    const flaky = makeBrowser(fake.port, "/flaky");
    await post(server, "/api/scheduleNext", alarmFor(flaky, at(200)));
    const done = await waitFor(() => fake.to("/flaky").find((d) => d.attempt === 2), {
      label: "retry on /flaky",
    });
    assert.deepEqual(decode(done, flaky), { title: "Time to mix!", body: "Round 1 finished" });
    assert.equal(fake.attempts("/flaky"), 2);
  });

  await check("a rate-limited push service is retried, then given up on", async () => {
    // 429 is the service saying "slow down", not "go away" — at a party
    // every timer ends at once. It must count as transient.
    const limited = makeBrowser(fake.port, "/limited");
    await post(server, "/api/scheduleNext", alarmFor(limited, at(200)));
    await waitFor(() => fake.attempts("/limited") === 3, { timeout: 15_000, label: "3 attempts" });
    await sleep(2_500);
    assert.equal(fake.attempts("/limited"), 3, "no more than SEND_ATTEMPTS");
    await waitFor(() => server.logs.join("").includes("FAILED for good"), {
      label: "failure log",
    });
    // Giving up is not the subscription's fault: it must not be marked dead.
    const status = await post(server, "/api/subscribe", { subscription: limited.subscription });
    assert.equal(status.body.resubscribe, false);
  });

  await check("one unresponsive push service does not stall the others", async () => {
    // The old worker ran one job at a time with no timeout, so the hung
    // /hang delivery below would have held back /ok forever.
    const hang = makeBrowser(fake.port, "/hang");
    const quick = makeBrowser(fake.port, "/ok");
    const before = fake.to("/ok").length;
    await post(server, "/api/scheduleNext", alarmFor(hang, at(300)));
    await post(server, "/api/scheduleNext", alarmFor(quick, at(1_200)));
    const deliveredQuick = await waitFor(() => fake.to("/ok")[before], {
      timeout: 4_000, // well under the 2.5s socket timeout + retry cycle
      label: "/ok delivered while /hang is pending",
    });
    assert.deepEqual(decode(deliveredQuick, quick), {
      title: "Time to mix!",
      body: "Round 1 finished",
    });
    // And the hung send times out, retries, and then succeeds.
    const recovered = await waitFor(() => fake.to("/hang").find((d) => d.attempt === 2), {
      label: "/hang retry",
    });
    assert.deepEqual(decode(recovered, hang), { title: "Time to mix!", body: "Round 1 finished" });
  });

  await check("a pending alarm survives a backend restart", async () => {
    // The queue lives in Redis, so losing the process mid-round costs
    // nothing. SIGKILL: no graceful drain to lean on.
    const survivor = makeBrowser(fake.port, "/ok");
    const before = fake.to("/ok").length;
    await post(server, "/api/scheduleNext", alarmFor(survivor, at(5_000), "Survivor", 3));
    await server.stop("SIGKILL");
    // A signal-killed child reports signalCode; exitCode stays null.
    assert.equal(server.child.signalCode, "SIGKILL");

    const revived = startServer({ vapid, port: server.port, env });
    t.after(() => revived.stop());
    await waitFor(async () => (await fetch(revived.url("/api/health"))).status === 200, {
      label: "revived server",
    });
    const deliveredLate = await waitFor(() => fake.to("/ok")[before], {
      timeout: 8_000,
      label: "alarm after restart",
    });
    assert.deepEqual(decode(deliveredLate, survivor), {
      title: "Survivor",
      body: "Round 3 finished",
    });
    server = revived; // remaining subtests talk to the live process
  });

  await check("refuses to start on a VAPID pair that only looks valid", async () => {
    // The exact pair from the 2026-12-03 incident: right shapes, and a
    // "private key" that is not the private half. Signed pushes would 403
    // forever and every client would be told to resubscribe.
    const broken = startServer({ vapid: generateVapidTheWrongWay(), port: await freePort() });
    await Promise.race([broken.exited, sleep(8_000)]);
    assert.notEqual(broken.child.exitCode, 0, "exited non-zero");
    assert.ok(broken.logs.join("").includes("does not belong"), "says why it refused");
  });

  await check("the fixture this guards against really is broken", async () => {
    // Otherwise the test above proves nothing.
    const wrong = generateVapidTheWrongWay();
    const ecdh = crypto.createECDH("prime256v1");
    ecdh.setPrivateKey(Buffer.from(wrong.privateKey, "base64url"));
    assert.notEqual(
      ecdh.getPublicKey().toString("base64url"),
      wrong.publicKey,
      "the PKCS#8 tail is not the private half of the SPKI point",
    );
  });

  await check("rejects malformed and out-of-range requests", async () => {
    const bad = await post(server, "/api/scheduleNext", { subscription: ok.subscription });
    assert.equal(bad.status, 400);

    const insecure = makeBrowser(fake.port, "/ok");
    insecure.subscription.endpoint = insecure.subscription.endpoint.replace("https://", "http://");
    assert.equal((await post(server, "/api/scheduleNext", alarmFor(insecure, at(500)))).status, 400);

    const far = await post(server, "/api/scheduleNext", alarmFor(ok, at(48 * 3600_000)));
    assert.equal(far.status, 400);
    assert.match(far.body.error, /out of range/);
  });

  await check("says 503 quickly when Redis is unavailable", async () => {
    const blind = startServer({ vapid, port: await freePort(), env: { REDIS_URL: "redis://127.0.0.1:1" } });
    t.after(() => blind.stop());
    const started = Date.now();
    await waitFor(async () => (await fetch(blind.url("/api/health"))).status === 503, {
      label: "unhealthy server",
    });
    const res = await post(blind, "/api/scheduleNext", alarmFor(ok, at(500)));
    assert.equal(res.status, 503);
    assert.ok(Date.now() - started < 10_000, "failed fast instead of hanging");
    const drained = Date.now();
    await blind.stop(); // the drain is bounded even though Redis never answers
    assert.ok(Date.now() - drained < 9_000, "SIGTERM still exits");
  });

  await check("rate-limits the scheduling endpoints per client", async () => {
    const strict = startServer({ vapid, port: await freePort(), env: { JOBS_PER_MINUTE: "5" } });
    t.after(() => strict.stop());
    await waitFor(async () => (await fetch(strict.url("/api/health"))).status === 200, {
      label: "strict server",
    });
    const statuses = [];
    for (let i = 0; i < 7; i++) {
      statuses.push((await post(strict, "/api/subscribe", { subscription: ok.subscription })).status);
    }
    assert.deepEqual(statuses, [200, 200, 200, 200, 200, 429, 429]);
    const health = await fetch(strict.url("/api/health"));
    assert.equal(health.status, 200, "health is not throttled");
  });
});
