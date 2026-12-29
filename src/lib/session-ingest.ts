import type { Session } from "next-auth";
import { saveToken, storedToken } from "@/lib/connector-tokens";

export const REMOVED_INGEST_PROVIDERS = new Set(["slack", "linkedin"]);

export function getAutoIngestTargets(provider?: string): string[] {
  if (provider === "google") return ["drive", "gmail"];
  if (provider === "github") return ["github"];
  if (provider === "notion") return ["notion"];
  return [];
}

export function getProviderDisplayName(provider: string): string {
  switch (provider) {
    case "drive":
      return "Google Drive";
    case "gmail":
      return "Gmail";
    case "github":
      return "GitHub";
    case "google":
      return "Google";
    case "notion":
      return "Notion";
    case "slack":
      return "Slack";
    case "linkedin":
      return "LinkedIn";
    default:
      return provider;
  }
}

function providerMatchesSession(sessionProvider: string | undefined, provider: string): boolean {
  if (sessionProvider === provider) return true;
  return sessionProvider === "google" && (provider === "drive" || provider === "gmail");
}

export async function getSessionAccessTokenForIngest(
  session: Session,
  provider: string
): Promise<string> {
  if (REMOVED_INGEST_PROVIDERS.has(provider)) {
    throw new Error(`${getProviderDisplayName(provider)} ingestion has been removed.`);
  }

  if (!session.user?.id) {
    throw new Error("Unauthenticated");
  }

  const stored = await storedToken(session.user.id, provider);
  if (stored) return stored;

  // Signed in before tokens were stored: keep the session's token from now on.
  if (session.accessToken && providerMatchesSession(session.provider, provider)) {
    await saveToken(session.user.id, provider, session.accessToken, session.refreshToken);
    return (await storedToken(session.user.id, provider)) ?? session.accessToken;
  }

  throw new Error(`Connect ${getProviderDisplayName(provider)} first, on the Sources page.`);
}
