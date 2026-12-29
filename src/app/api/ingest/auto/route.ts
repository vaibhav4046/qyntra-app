import { auth } from "@/lib/auth";
import { runIngest } from "@/lib/ingest";
import {
  getAutoIngestTargets,
  getProviderDisplayName,
  getSessionAccessTokenForIngest,
} from "@/lib/session-ingest";
import { hasSupabase, ensureProfile, supabaseAdmin } from "@/lib/supabase";

export const maxDuration = 60;

interface AutoIngestResult {
  provider: string;
  label: string;
  inserted?: number;
  error?: string;
}

export async function POST() {
  if (!hasSupabase()) {
    return Response.json({ ok: false, error: "Supabase not configured" }, { status: 503 });
  }

  const session = await auth();
  if (!session?.user?.id) {
    return Response.json({ ok: false, error: "Unauthenticated" }, { status: 401 });
  }

  // CRITICAL: Ensure profile exists before inserting files (FK constraint)
  try {
    await ensureProfile(session.user.id, session.user.email, session.user.name);
  } catch (err) {
    return Response.json({ ok: false, error: (err as Error).message }, { status: 500 });
  }

  // Every source connected to this workspace, plus the provider just used to sign in.
  const { data: connected } = await supabaseAdmin()
    .from("connectors")
    .select("provider")
    .eq("user_id", session.user.id)
    .eq("is_on", true)
    .not("access_token", "is", null);
  const targets = [...new Set([...getAutoIngestTargets(session.provider), ...(connected || []).map((c) => c.provider as string)])];
  if (!targets.length) {
    return Response.json({ ok: false, error: "Connect a source first, on the Sources page." }, { status: 400 });
  }

  const results: AutoIngestResult[] = [];

  for (const provider of targets) {
    try {
      const accessToken = await getSessionAccessTokenForIngest(session, provider);
      const result = await runIngest(provider, accessToken, session.user.id);
      results.push({
        provider,
        label: getProviderDisplayName(provider),
        inserted: result.inserted,
      });
    } catch (err) {
      results.push({
        provider,
        label: getProviderDisplayName(provider),
        error: (err as Error).message,
      });
    }
  }

  const ok = results.some((result) => typeof result.inserted === "number");
  return Response.json({ ok, provider: session.provider, results }, { status: ok ? 200 : 500 });
}
