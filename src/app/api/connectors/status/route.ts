import { auth } from "@/lib/auth";
import { supabaseAdmin, hasSupabase } from "@/lib/supabase";

const SOURCES = ["drive", "notion", "gmail", "desktop", "github"];

/** What is really connected and saved for the signed-in user. */
export async function GET() {
  const session = await auth();
  const userId = session?.user?.id;
  if (!userId || !hasSupabase()) return Response.json({ error: "Unauthenticated" }, { status: 401 });

  const sb = supabaseAdmin();
  const { data: rows, error } = await sb.from("connectors").select("provider,is_on,access_token").eq("user_id", userId);
  if (error) return Response.json({ error: error.message }, { status: 500 });

  const connectors = Object.fromEntries(
    await Promise.all(
      SOURCES.map(async (id) => {
        const { count } = await sb.from("files").select("id", { count: "exact", head: true }).eq("user_id", userId).eq("source", id);
        const row = rows?.find((r) => r.provider === id);
        const on = id === "desktop" ? Boolean(count) : Boolean(row?.is_on && row.access_token);
        return [id, { on, count: count ?? 0 }] as const;
      })
    )
  );
  return Response.json({ connectors });
}

/** Pause or resume the daily sync for one connected source. */
export async function POST(req: Request) {
  const session = await auth();
  const userId = session?.user?.id;
  if (!userId || !hasSupabase()) return Response.json({ error: "Unauthenticated" }, { status: 401 });

  const body = (await req.json().catch(() => ({}))) as { provider?: string; on?: boolean };
  if (!body.provider || !SOURCES.includes(body.provider)) return Response.json({ error: "Unknown source" }, { status: 400 });

  const { error } = await supabaseAdmin()
    .from("connectors")
    .update({ is_on: Boolean(body.on) })
    .eq("user_id", userId)
    .eq("provider", body.provider);
  if (error) return Response.json({ error: error.message }, { status: 500 });
  return Response.json({ ok: true });
}
