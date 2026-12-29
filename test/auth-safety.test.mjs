import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createHmac } from "node:crypto";
import { db } from "./supabase-stub.mjs";

const load = (path) => import(new URL(`../src/${path}`, import.meta.url).href);
const victim = "victim@example.com";
const sent = [];
globalThis.fetch = async (url, init) => { sent.push({ url: String(url), body: JSON.parse(init.body) }); return { ok: true }; };
const signup = async (body, headers = {}) => {
  const { POST } = await load("app/api/signup/route.ts");
  const res = await POST(new Request("https://qyntra-app.vercel.app/api/signup", { method: "POST", headers, body: JSON.stringify(body) }));
  return { status: res.status, json: await res.json() };
};

beforeEach(() => {
  sent.length = 0; db.writes.length = 0; db.profiles.length = 0;
  Object.assign(process.env, { NODE_ENV: "production", AUTH_SECRET: "test-secret", RESEND_API_KEY: "test-key", NEXTAUTH_URL: "https://qyntra-app.vercel.app" });
});

test("sign-up never returns the sign-in link, for a new or an existing account", async () => {
  for (const existing of [false, true]) {
    db.profiles.length = 0;
    if (existing) db.profiles.push({ id: "email:abc", email: victim, provider: "email" });
    const { json } = await signup({ email: victim });
    assert.ok(!JSON.stringify(json).includes("token="), "response carries a sign-in token");
  }
});

test("sign-up without email delivery fails closed", async () => {
  delete process.env.RESEND_API_KEY;
  const { status, json } = await signup({ email: victim });
  assert.equal(status, 503);
  assert.ok(!JSON.stringify(json).includes("token="));
});

test("a stranger cannot set a password on an account", async () => {
  db.profiles.push({ id: "email:abc", email: victim, provider: "email" });
  await signup({ email: victim, password: "attacker-password" });
  assert.deepEqual(db.writes, []);
});

test("password sign-in is gone, so an old planted password is useless", () => {
  assert.ok(!existsSync(new URL("../src/app/api/signin/route.ts", import.meta.url)));
});

test("the emailed link ignores the Origin header", async () => {
  await signup({ email: victim }, { origin: "https://attacker.example" });
  assert.equal(sent.length, 1);
  assert.ok(!sent[0].body.html.includes("attacker.example"));
  assert.ok(sent[0].body.html.includes("https://qyntra-app.vercel.app/signin/magic?token="));
});

test("in production, no link is signed or accepted without a secret", async () => {
  const { signMagicToken, verifyMagicToken } = await load("lib/magic-link.ts");
  delete process.env.AUTH_SECRET; delete process.env.NEXTAUTH_SECRET;
  const body = Buffer.from(JSON.stringify({ email: victim, exp: Date.now() + 60000 })).toString("base64url");
  const forged = `${body}.${createHmac("sha256", "qyntra-fallback-secret-dev-only").update(body).digest("base64url")}`;
  assert.equal(verifyMagicToken(forged), null);
  assert.throws(() => signMagicToken({ email: victim }));
});

test("emails that start the same get different account ids; existing email accounts keep theirs", async () => {
  const { emailUserId } = await load("lib/email-id.ts");
  assert.notEqual(emailUserId("alexander.smith@example.com"), emailUserId("alexander.smith@attacker.example"));
  assert.equal(emailUserId(victim, { id: "email:legacy123", email: victim }), "email:legacy123");
  assert.notEqual(emailUserId(victim, { id: "github:42", email: victim }), "github:42");
});

test("the resync job stays closed when its secret is unset", async () => {
  delete process.env.CRON_SECRET;
  const { GET } = await load("app/api/cron/resync/route.ts");
  const res = await GET(new Request("https://qyntra-app.vercel.app/api/cron/resync"));
  assert.equal(res.status, 401);
});
