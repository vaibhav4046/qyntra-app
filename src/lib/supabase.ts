import { createClient, type SupabaseClient } from "@supabase/supabase-js";

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const serviceRole = process.env.SUPABASE_SERVICE_ROLE_KEY;

let _admin: SupabaseClient | null = null;
let _browser: SupabaseClient | null = null;

/**
 * Admin client (server-only). Bypasses RLS. Never expose to browser.
 */
export function supabaseAdmin(): SupabaseClient {
  if (!url || !serviceRole) {
    throw new Error("Supabase env missing: NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY required");
  }
  if (!_admin) {
    _admin = createClient(url, serviceRole, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
  }
  return _admin;
}

/**
 * Browser client (anon key, RLS-enforced).
 */
export function supabaseBrowser(): SupabaseClient {
  if (!url || !anon) {
    throw new Error("Supabase env missing");
  }
  if (!_browser) {
    _browser = createClient(url, anon);
  }
  return _browser;
}

export function hasSupabase(): boolean {
  return Boolean(url && (anon || serviceRole));
}

/**
 * Ensure a profiles row exists for the given user id/email.
 * Call this before any operation that references user_id via FK.
 */
export async function ensureProfile(userId: string, email?: string | null, name?: string | null) {
  if (!hasSupabase() || !userId) return;
  const sb = supabaseAdmin();
  const { data, error } = await sb.from("profiles").select("id").eq("id", userId).maybeSingle();
  if (error) throw new Error(`Profile lookup failed: ${error.message}`);
  if (data) return;

  const row = { id: userId, email: email || null, name: name || null, provider: userId.split(":")[0] || "unknown" };
  let { error: failed } = await sb.from("profiles").insert(row);
  // The address belongs to another sign-in method. Keep the accounts separate and save this one without it.
  if (failed?.code === "23505" && row.email) ({ error: failed } = await sb.from("profiles").insert({ ...row, email: null }));
  // 23505 now means another request created this id first.
  if (failed && failed.code !== "23505") throw new Error(`Could not create the profile: ${failed.message}`);
}
