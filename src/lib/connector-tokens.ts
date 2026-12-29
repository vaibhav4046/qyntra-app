import { supabaseAdmin } from "@/lib/supabase";
import { refreshGoogleToken } from "@/lib/token-refresh";

/**
 * Tokens live with the workspace, not with the browser session, so every connected
 * source can sync whichever provider the user signed in with.
 */
export async function saveToken(userId: string, provider: string, accessToken: string, refreshToken?: string) {
  const { error } = await supabaseAdmin()
    .from("connectors")
    .upsert(
      {
        user_id: userId,
        provider,
        is_on: true,
        access_token: accessToken,
        ...(refreshToken ? { refresh_token: refreshToken } : {}),
      },
      { onConflict: "user_id,provider" }
    );
  if (error) throw new Error(`Could not save the ${provider} connection: ${error.message}`);
}

/** A usable access token for a connected source, or null when it is not connected. */
export async function storedToken(userId: string, provider: string): Promise<string | null> {
  const { data } = await supabaseAdmin()
    .from("connectors")
    .select("access_token,refresh_token")
    .eq("user_id", userId)
    .eq("provider", provider)
    .maybeSingle();
  if (!data?.access_token) return null;
  // Google tokens last one hour; the refresh token renews them.
  if ((provider === "drive" || provider === "gmail") && data.refresh_token) {
    const fresh = await refreshGoogleToken(data.refresh_token);
    if (fresh?.access_token) return fresh.access_token;
  }
  return data.access_token;
}
