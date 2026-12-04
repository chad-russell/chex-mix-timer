// Generate a VAPID pair for the push scheduler — and PROVE it before it is
// used anywhere. A bad pair is the worst failure this service has: every
// push is rejected 403 and nobody is told why.
//
//   node scripts/vapid-keys.mjs                    # generate, prove, print the public key
//   node scripts/vapid-keys.mjs ./env.txt          # ... and write VAPID_*_KEY lines (0600)
//   node scripts/vapid-keys.mjs --verify ./env.txt # prove an EXISTING pair instead
//
// --verify reads VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY from an env file, so
// it doubles as the rotation runbook: decrypt the secret, prove it, deploy.
//
// The proof, on the generated pair:
//   1. the public point is what the private scalar derives to, and
//   2. a VAPID Authorization header signed by web-push with that scalar
//      verifies under the public key (ES256) — what a push service checks.
//
// The private key is the RAW 32-byte scalar (base64url), exactly what
// web-push's Buffer.from(privateKey, "base64url") expects. Do not take it
// from a PKCS#8/DER export by slicing the tail: on current Node that export
// ends with the PUBLIC key, so the last 32 bytes are a coordinate, not the
// scalar. (That mistake shipped once, 2026-12-03.)

import crypto from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";

const webpushPath = createRequire(import.meta.url).resolve("web-push");
const wp = createRequire(webpushPath)(webpushPath);

const args = process.argv.slice(2);
const verifying = args[0] === "--verify";
const out = verifying ? args[1] : args[0];
let publicKey;
let privateKey;
if (verifying) {
  const env = readFileSync(out, "utf8");
  publicKey = /^VAPID_PUBLIC_KEY=(\S+)$/m.exec(env)?.[1];
  privateKey = /^VAPID_PRIVATE_KEY=(\S+)$/m.exec(env)?.[1];
  if (!publicKey || !privateKey) {
    console.error(`no VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY lines in ${out}`);
    process.exit(2);
  }
} else {
  const ecdh = crypto.createECDH("prime256v1");
  ecdh.generateKeys();
  publicKey = ecdh.getPublicKey().toString("base64url");      // 65-byte uncompressed point
  privateKey = ecdh.getPrivateKey().toString("base64url");    // 32-byte scalar
}

const check = crypto.createECDH("prime256v1");
check.setPrivateKey(Buffer.from(privateKey, "base64url"));
const derived = check.getPublicKey().equals(Buffer.from(publicKey, "base64url"));

wp.setVapidDetails("mailto:ops@example.invalid", publicKey, privateKey);
const { headers } = wp.generateRequestDetails(
  { endpoint: "https://push.example.invalid/x", keys: { p256dh: publicKey, auth: "a".repeat(22) } },
  "{}",
);
// Header shape: "vapid t=<jwt>, k=<publicKey>".
const params = Object.fromEntries(
  headers.Authorization.slice("vapid ".length).split(",").map((kv) => kv.split("=").map((part) => part.trim())),
);
const [h, p, s] = params.t.split(".");
const key = crypto.createPublicKey({
  key: { kty: "EC", crv: "P-256", x: Buffer.from(publicKey, "base64url").subarray(1, 33).toString("base64url"), y: Buffer.from(publicKey, "base64url").subarray(33).toString("base64url") },
  format: "jwk",
});
const verified = crypto.verify("sha256", Buffer.from(`${h}.${p}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(s, "base64url"));

const good = derived && params.k === publicKey && verified;
if (!verifying && out) {
  if (!good) {
    console.error("refusing to write: the generated pair failed its own proof");
    process.exit(1);
  }
  writeFileSync(out, `VAPID_PUBLIC_KEY=${publicKey}\nVAPID_PRIVATE_KEY=${privateKey}\n`, { mode: 0o600 });
}
console.log(JSON.stringify({ mode: verifying ? "verify" : "generate", publicKey, scalarDerivesToPoint: derived, advertisedKeyMatches: params.k === publicKey, signatureVerifies: verified }));
if (!good) {
  console.error("PROOF FAILED — do not deploy this pair");
  process.exit(1);
}
