import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { db, resetDb } from "./fake-db.mjs";

const load = (path) => import(new URL(`../src/lib/${path}`, import.meta.url).href);
const row = (source, source_id, user_id = "github:1") => ({ user_id, source, source_id, kind: "DOC", title: source_id });
const ids = () => db.files.map((f) => f.source_id).sort();
const reply = (body) => ({ ok: true, json: async () => body, text: async () => JSON.stringify(body) });

beforeEach(() => { resetDb(); db.profiles.push({ id: "github:1", email: "me@example.com" }); });

test("a second sign-in method with the same email can still save files", async () => {
  const { ensureProfile } = await load("supabase.ts");
  const { ingestRows } = await load("ingest.ts");
  await ensureProfile("notion:9", "me@example.com");
  assert.equal(await ingestRows([row("notion", "p1", "notion:9")]), 1);
});

test("a failed save keeps what was synced before", async () => {
  const { ingestRows } = await load("ingest.ts");
  await ingestRows([row("notion", "old")]);
  db.fail.add("files.insert");
  await assert.rejects(ingestRows([row("notion", "new")]));
  assert.deepEqual(ids(), ["old"]);
});

test("syncing two sources twice makes no duplicates", async () => {
  const { ingestRows } = await load("ingest.ts");
  for (let i = 0; i < 2; i++) await ingestRows([row("drive", "d1"), row("gmail", "g1")]);
  assert.deepEqual(ids(), ["d1", "g1"]);
});

test("a list that failed to load keeps its earlier items", async () => {
  const { ingestRows } = await load("ingest.ts");
  await ingestRows([row("github", "repo:1"), row("github", "issue:1")]);
  await ingestRows([row("github", "repo:2")], ["issue:"]);
  assert.deepEqual(ids(), ["issue:1", "repo:2"]);
});

test("an expired Google token is renewed from the stored refresh token", async () => {
  const { saveToken, storedToken } = await load("connector-tokens.ts");
  await saveToken("github:1", "drive", "old", "refresh");
  globalThis.fetch = async () => reply({ access_token: "fresh" });
  assert.equal(await storedToken("github:1", "drive"), "fresh");
});

test("a connected source syncs whichever provider you signed in with", async () => {
  const { saveToken } = await load("connector-tokens.ts");
  const { getSessionAccessTokenForIngest } = await load("session-ingest.ts");
  await saveToken("github:1", "notion", "notion-token");
  const session = { user: { id: "github:1" }, provider: "github", accessToken: "gh" };
  assert.equal(await getSessionAccessTokenForIngest(session, "notion"), "notion-token");
  await assert.rejects(getSessionAccessTokenForIngest(session, "gmail"), /Connect Gmail/);
});

test("Notion sync reads every result page and any title property", async () => {
  const { fetchNotionPages } = await load("ingest.ts");
  const page = (id, name) => ({ id, url: "u", last_edited_time: "2026-01-01", properties: { [name]: { type: "title", title: [{ plain_text: id }] } } });
  globalThis.fetch = async (url, init) => {
    if (!String(url).endsWith("/search")) return reply({ results: [] });
    return JSON.parse(init.body).start_cursor
      ? reply({ results: [page("second", "Task")], has_more: false })
      : reply({ results: [page("first", "Name")], has_more: true, next_cursor: "c" });
  };
  assert.deepEqual((await fetchNotionPages("t", "github:1")).map((r) => r.title), ["first", "second"]);
});

test("chat picks the file that answers the question, however old", async () => {
  const { rankFiles } = await load("retrieve.ts");
  const files = Array.from({ length: 80 }, (_, i) => ({ title: `note ${i}`, content: "weekly shopping list" }));
  files.push({ title: "visa.txt", content: `${"filler ".repeat(500)}the sponsorship licence expires in June` });
  const [top] = rankFiles(files, "When does the sponsorship licence expire?");
  assert.equal(top.title, "visa.txt");
  assert.ok(top.excerpt.includes("expires in June"));
});

test("text is read from any text file and from PDF, never from binary files", async () => {
  const { extractText } = await load("extract.ts");
  assert.equal(await extractText(Buffer.from("a: 1\n"), "config.yaml"), "a: 1\n");
  assert.equal(await extractText(Buffer.from([1, 0, 2, 0]), "old.doc"), "");
  const stream = "BT /F1 12 Tf 72 700 Td (Hello Qyntra) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((body, i) => { const at = pdf.length; pdf += `${i + 1} 0 obj\n${body}\nendobj\n`; return at; });
  const xref = pdf.length;
  pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  assert.match(await extractText(Buffer.from(pdf, "latin1"), "a.pdf"), /Hello Qyntra/);
});
