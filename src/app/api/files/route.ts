import { auth } from "@/lib/auth";
import { supabaseAdmin, hasSupabase, ensureProfile } from "@/lib/supabase";
import { extractText } from "@/lib/extract";

export async function GET(req: Request) {
  const session = await auth();
  if (!session?.user?.id) {
    return Response.json({ files: [], error: "Unauthenticated" }, { status: 401 });
  }
  if (!hasSupabase()) {
    return Response.json({ files: [] });
  }
  const url = new URL(req.url);
  const source = url.searchParams.get("source");
  const limit = Math.min(parseInt(url.searchParams.get("limit") || "200", 10), 500);

  try {
    const sb = supabaseAdmin();
    let q = sb
      .from("files")
      .select("id,source,source_id,source_url,kind,title,summary,tags,last_modified,created_at")
      .eq("user_id", session.user.id)
      .order("created_at", { ascending: false })
      .limit(limit);
    if (source) q = q.eq("source", source);
    const { data, error } = await q;
    if (error) return Response.json({ files: [], error: error.message }, { status: 500 });
    return Response.json({ files: data || [] });
  } catch (err) {
    return Response.json({ files: [], error: (err as Error).message }, { status: 500 });
  }
}

function detectKind(filename: string): string {
  const ext = filename.split(".").pop()?.toLowerCase() || "";
  if (ext === "pdf") return "PDF";
  if (ext === "md" || ext === "markdown") return "DOC";
  if (ext === "txt" || ext === "text") return "DOC";
  if (ext === "docx") return "DOC";
  if (ext === "csv" || ext === "json" || ext === "xml") return "DOC";
  return "DOC";
}

export async function POST(req: Request) {
  const session = await auth();
  if (!session?.user?.id) {
    return Response.json({ error: "Unauthenticated" }, { status: 401 });
  }
  if (!hasSupabase()) {
    return Response.json({ error: "Supabase not configured" }, { status: 503 });
  }

  try {
    // CRITICAL: Ensure profile exists before inserting files (FK constraint)
    await ensureProfile(session.user.id, session.user.email, session.user.name);

    const formData = await req.formData();
    const file = formData.get("file") as File | null;
    if (!file) {
      return Response.json({ error: "No file provided" }, { status: 400 });
    }

    const filename = file.name || "untitled";
    // The path inside the picked folder identifies the file, so re-uploading replaces it.
    const path = String(formData.get("path") || filename);
    const content = await extractText(Buffer.from(await file.arrayBuffer()), filename);
    const kind = detectKind(filename);

    const sb = supabaseAdmin();
    const { data: older } = await sb
      .from("files")
      .select("id")
      .eq("user_id", session.user.id)
      .eq("source", "desktop")
      .eq("source_id", path);
    const { data, error } = await sb
      .from("files")
      .insert({
        user_id: session.user.id,
        source: "desktop",
        source_id: path,
        title: filename,
        summary: content ? content.slice(0, 300) + (content.length > 300 ? "…" : "") : undefined,
        content: content || undefined,
        kind,
        tags: ["desktop", kind.toLowerCase()],
      })
      .select("id")
      .single();

    if (error) {
      return Response.json({ error: error.message }, { status: 500 });
    }
    if (older?.length) await sb.from("files").delete().in("id", older.map((f) => f.id));

    return Response.json({ ok: true, id: data?.id, title: filename, kind, chars: content.length });
  } catch (err) {
    return Response.json({ error: (err as Error).message }, { status: 500 });
  }
}
