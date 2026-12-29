import { supabaseAdmin } from "@/lib/supabase";

export interface IngestRow {
  user_id: string;
  source: string;
  source_id?: string;
  source_url?: string;
  kind: string;
  title: string;
  summary?: string;
  content?: string;
  tags?: string[];
  last_modified?: string;
}

export interface IngestResult {
  inserted: number;
  source: string;
  message?: string;
}

const MAX_CONTENT = 12_000;

/**
 * Replace a user's rows for every source present in `rows`. The new rows go in first, so a failed
 * save keeps the old ones. Old rows whose source_id starts with a `keep` prefix stay.
 */
export async function ingestRows(rows: IngestRow[], keep: string[] = []): Promise<number> {
  if (!rows.length) return 0;
  const sb = supabaseAdmin();
  const userId = rows[0].user_id;
  const sources = [...new Set(rows.map((r) => r.source))];

  const { data: old, error: readErr } = await sb.from("files").select("id,source_id").eq("user_id", userId).in("source", sources);
  if (readErr) throw new Error(`Supabase read failed: ${readErr.message}`);

  // Postgres rejects NUL characters.
  const clean = rows.map((r) => (r.content ? { ...r, content: r.content.replace(/\u0000/g, "") } : r));
  const { error } = await sb.from("files").insert(clean);
  if (error) throw new Error(`Supabase insert failed: ${error.message}`);

  const stale = (old || []).filter((o) => !keep.some((p) => o.source_id?.startsWith(p))).map((o) => o.id);
  for (let i = 0; i < stale.length; i += 100) {
    const { error: delErr } = await sb.from("files").delete().in("id", stale.slice(i, i + 100));
    if (delErr) throw new Error(`Supabase delete failed: ${delErr.message}`);
  }
  return rows.length;
}

/** Record a finished sync. Tokens and the on/off switch are left as they are. */
export async function markConnectorSynced(userId: string, provider: string, itemCount: number) {
  await supabaseAdmin()
    .from("connectors")
    .update({ item_count: itemCount, last_sync: new Date().toISOString() })
    .eq("user_id", userId)
    .eq("provider", provider);
}

/** fetch with one retry when the provider asks us to slow down. */
async function call(url: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(url, init);
  if (res.status !== 429) return res;
  await new Promise((done) => setTimeout(done, 1500));
  return fetch(url, init);
}

/** Run `work` over `items`, a few at a time, keeping the order. */
async function inBatches<T, R>(items: T[], size: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += size) out.push(...(await Promise.all(items.slice(i, i + size).map(work))));
  return out;
}

/** The body text of one item, or "" when it cannot be read. */
async function text(url: string, headers: Record<string, string>): Promise<string> {
  try {
    const res = await call(url, { headers });
    return res.ok ? (await res.text()).slice(0, MAX_CONTENT) : "";
  } catch {
    return "";
  }
}

// ─── Notion ──────────────────────────────────────

interface NotionPage {
  id: string;
  url: string;
  properties?: Record<string, { type?: string; title?: { plain_text?: string }[] }>;
  last_edited_time: string;
}

interface NotionBlock {
  type: string;
  [k: string]: unknown;
}

function extractBlockText(block: NotionBlock): string {
  // Each Notion block has a payload keyed by its type, containing a rich_text array
  const payload = block[block.type] as { rich_text?: { plain_text?: string }[] } | undefined;
  return payload?.rich_text?.map((rt) => rt.plain_text || "").join("") || "";
}

const notionHeaders = (token: string) => ({ Authorization: `Bearer ${token}`, "Notion-Version": "2022-06-28" });

async function fetchNotionPageContent(token: string, pageId: string): Promise<string> {
  const lines: string[] = [];
  let cursor = "";
  try {
    for (let i = 0; i < 3; i++) {
      const res = await call(`https://api.notion.com/v1/blocks/${pageId}/children?page_size=100${cursor}`, {
        headers: notionHeaders(token),
      });
      if (!res.ok) break;
      const data = await res.json();
      lines.push(...((data.results || []) as NotionBlock[]).map(extractBlockText).filter(Boolean));
      if (!data.has_more) break;
      cursor = `&start_cursor=${data.next_cursor}`;
    }
  } catch {}
  return lines.join("\n").slice(0, MAX_CONTENT);
}

export async function fetchNotionPages(token: string, userId: string): Promise<IngestRow[]> {
  const pages: NotionPage[] = [];
  let cursor: string | undefined;
  do {
    const res = await call("https://api.notion.com/v1/search", {
      method: "POST",
      headers: { ...notionHeaders(token), "Content-Type": "application/json" },
      body: JSON.stringify({ page_size: 50, filter: { property: "object", value: "page" }, start_cursor: cursor }),
    });
    if (!res.ok) throw new Error(`Notion API ${res.status}: ${await res.text()}`);
    const data = await res.json();
    pages.push(...(data.results || []));
    cursor = data.has_more ? data.next_cursor : undefined;
  } while (cursor && pages.length < 100);

  return inBatches(pages, 3, async (p) => {
    const content = await fetchNotionPageContent(token, p.id);
    // The title property can have any name; find it by type.
    const title = Object.values(p.properties || {}).find((v) => v.type === "title")?.title?.map((t) => t.plain_text).join("");
    return {
      user_id: userId,
      source: "notion",
      source_id: p.id,
      source_url: p.url,
      kind: "PAGE",
      title: title || "Untitled",
      summary: content.slice(0, 240) || undefined,
      content: content || undefined,
      last_modified: p.last_edited_time,
      tags: ["notion"],
    };
  });
}

// ─── Google Drive ────────────────────────────────

interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime: string;
  webViewLink?: string;
}

function driveTextUrl(f: DriveFile): string | null {
  const base = `https://www.googleapis.com/drive/v3/files/${f.id}`;
  if (f.mimeType === "application/vnd.google-apps.spreadsheet") return `${base}/export?mimeType=text/csv`;
  if (/vnd\.google-apps\.(document|presentation)$/.test(f.mimeType)) return `${base}/export?mimeType=text/plain`;
  if (f.mimeType.startsWith("text/") || f.mimeType === "application/json") return `${base}?alt=media`;
  return null;
}

export async function fetchDriveFiles(token: string, userId: string): Promise<IngestRow[]> {
  const headers = { Authorization: `Bearer ${token}` };
  const res = await call(
    "https://www.googleapis.com/drive/v3/files?pageSize=100&orderBy=modifiedTime%20desc&q=trashed%3Dfalse&fields=files(id,name,mimeType,modifiedTime,webViewLink)",
    { headers }
  );
  if (!res.ok) throw new Error(`Drive API ${res.status}: ${await res.text()}`);
  const files: DriveFile[] = (await res.json()).files || [];
  // Text is read for the 40 most recent files; the rest are listed by name.
  return inBatches(
    files.map((f, i) => ({ f, url: i < 40 ? driveTextUrl(f) : null })),
    5,
    async ({ f, url }) => {
      const content = url ? await text(url, headers) : "";
      return {
        user_id: userId,
        source: "drive",
        source_id: f.id,
        source_url: f.webViewLink,
        kind: f.mimeType.includes("spreadsheet") ? "SHEET" : f.mimeType.includes("presentation") ? "SLIDES" : f.mimeType.includes("pdf") ? "PDF" : "DOC",
        title: f.name,
        summary: content.slice(0, 240) || undefined,
        content: content || undefined,
        last_modified: f.modifiedTime,
        tags: ["drive"],
      };
    }
  );
}

// ─── Gmail ───────────────────────────────────────

interface GmailPart {
  mimeType?: string;
  body?: { data?: string };
  parts?: GmailPart[];
  headers?: { name: string; value: string }[];
}

function plainText(part?: GmailPart): string {
  if (!part) return "";
  if (part.mimeType === "text/plain" && part.body?.data) return Buffer.from(part.body.data, "base64url").toString("utf-8");
  return (part.parts || []).map(plainText).filter(Boolean).join("\n");
}

export async function fetchGmailMessages(token: string, userId: string): Promise<IngestRow[]> {
  const headers = { Authorization: `Bearer ${token}` };
  const list = await call("https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=40&q=in:inbox", { headers });
  if (!list.ok) throw new Error(`Gmail API ${list.status}: ${await list.text()}`);
  const ids: string[] = ((await list.json()).messages || []).map((m: { id: string }) => m.id);

  const rows = await inBatches(ids, 5, async (id): Promise<IngestRow | null> => {
    const res = await call(`https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}?format=full`, { headers });
    if (!res.ok) return null;
    const m = await res.json();
    const head = Object.fromEntries(((m.payload?.headers || []) as { name: string; value: string }[]).map((h) => [h.name, h.value]));
    const date = new Date(head.Date || "");
    const body = plainText(m.payload) || m.snippet || "";
    return {
      user_id: userId,
      source: "gmail",
      source_id: m.id,
      source_url: `https://mail.google.com/mail/u/0/#inbox/${m.id}`,
      kind: "EMAIL",
      title: head.Subject || "(no subject)",
      summary: m.snippet,
      content: `From: ${head.From || ""}\nDate: ${head.Date || ""}\n\n${body}`.slice(0, MAX_CONTENT),
      last_modified: Number.isNaN(date.getTime()) ? undefined : date.toISOString(),
      tags: ["gmail"],
    };
  });
  return rows.filter((r): r is IngestRow => r !== null);
}

// ─── GitHub ──────────────────────────────────────

interface GhRepo {
  id: number;
  name: string;
  full_name: string;
  description: string | null;
  html_url: string;
  updated_at: string;
  language: string | null;
  fork?: boolean;
}

interface GhGist {
  id: string;
  description: string | null;
  html_url: string;
  updated_at: string;
  files?: Record<string, { filename?: string; language?: string | null }>;
}

interface GhIssue {
  id: number;
  title: string;
  body: string | null;
  html_url: string;
  updated_at: string;
  state: string;
  pull_request?: unknown;
}

const githubHeaders = (token: string) => ({
  Authorization: `Bearer ${token}`,
  Accept: "application/vnd.github+json",
  "X-GitHub-Api-Version": "2022-11-28",
});

async function fetchGithubJson<T>(token: string, path: string): Promise<T> {
  const res = await call(`https://api.github.com${path}`, { headers: githubHeaders(token) });
  if (!res.ok) throw new Error(`GitHub API ${res.status}: ${await res.text()}`);
  return res.json() as Promise<T>;
}

/** Rows from the lists that loaded, plus the source_id prefixes of the lists that did not. */
export async function fetchGithubData(token: string, userId: string): Promise<{ rows: IngestRow[]; failed: string[] }> {
  const results = await Promise.allSettled([
    fetchGithubJson<GhRepo[]>(token, "/user/repos?per_page=100&sort=updated"),
    fetchGithubJson<GhGist[]>(token, "/gists?per_page=50"),
    fetchGithubJson<GhIssue[]>(token, "/issues?filter=all&state=all&per_page=50"),
    fetchGithubJson<GhRepo[]>(token, "/user/starred?per_page=50&sort=updated"),
  ] as const);
  if (results.every((r) => r.status === "rejected")) throw (results[0] as PromiseRejectedResult).reason;

  const prefixes = [["repo:"], ["gist:"], ["issue:", "pr:"], ["starred:"]];
  const failed = results.flatMap((r, i) => (r.status === "rejected" ? prefixes[i] : []));
  const [repos, gists, issues, starred] = results.map((r) => (r.status === "fulfilled" ? r.value : [])) as [GhRepo[], GhGist[], GhIssue[], GhRepo[]];

  // READMEs make your own repositories searchable: the 30 most recently updated, forks excluded.
  const own = repos.filter((r) => !r.fork).slice(0, 30);
  const readmes = new Map(
    await inBatches(own, 5, async (r) => [
      r.id,
      await text(`https://api.github.com/repos/${r.full_name}/readme`, { ...githubHeaders(token), Accept: "application/vnd.github.raw+json" }),
    ] as const)
  );

  const base = { user_id: userId, source: "github" };
  const rows: IngestRow[] = [
    ...repos.map((r) => ({
      ...base,
      source_id: `repo:${r.id}`,
      source_url: r.html_url,
      kind: "REPO",
      title: r.full_name,
      summary: r.description || undefined,
      content: readmes.get(r.id) || undefined,
      last_modified: r.updated_at,
      tags: ["github", "repo", r.language || ""].filter(Boolean),
    })),
    ...gists.map((g) => {
      const files = Object.values(g.files || {});
      return {
        ...base,
        source_id: `gist:${g.id}`,
        source_url: g.html_url,
        kind: "GIST",
        title: g.description || files[0]?.filename || "Untitled gist",
        summary: files.map((f) => f.filename).filter(Boolean).join(", ") || undefined,
        last_modified: g.updated_at,
        tags: ["github", "gist", files[0]?.language || ""].filter(Boolean),
      };
    }),
    ...issues.map((i) => ({
      ...base,
      source_id: `${i.pull_request ? "pr" : "issue"}:${i.id}`,
      source_url: i.html_url,
      kind: i.pull_request ? "PULL_REQUEST" : "ISSUE",
      title: i.title,
      summary: i.body?.slice(0, 300) || undefined,
      content: i.body?.slice(0, MAX_CONTENT) || undefined,
      last_modified: i.updated_at,
      tags: ["github", i.pull_request ? "pull-request" : "issue", i.state],
    })),
    ...starred.map((r) => ({
      ...base,
      source_id: `starred:${r.id}`,
      source_url: r.html_url,
      kind: "STARRED_REPO",
      title: r.full_name,
      summary: r.description || undefined,
      last_modified: r.updated_at,
      tags: ["github", "starred", r.language || ""].filter(Boolean),
    })),
  ];
  return { rows, failed };
}

export async function runIngest(provider: string, accessToken: string, userId: string): Promise<IngestResult> {
  let rows: IngestRow[] = [];
  let failed: string[] = [];

  switch (provider) {
    case "notion":
      rows = await fetchNotionPages(accessToken, userId);
      break;
    case "drive":
      rows = await fetchDriveFiles(accessToken, userId);
      break;
    case "gmail":
      rows = await fetchGmailMessages(accessToken, userId);
      break;
    case "github":
      ({ rows, failed } = await fetchGithubData(accessToken, userId));
      break;
    default:
      return { inserted: 0, source: provider, message: `Unsupported provider: ${provider}` };
  }

  const inserted = await ingestRows(rows, failed);
  await markConnectorSynced(userId, provider, inserted);
  const message = failed.length ? "Some GitHub lists did not load; their earlier items were kept." : undefined;
  return { inserted, source: provider, message };
}
