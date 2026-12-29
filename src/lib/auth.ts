import NextAuth, { type DefaultSession } from "next-auth";
import Google from "next-auth/providers/google";
import GitHub from "next-auth/providers/github";
import Notion from "next-auth/providers/notion";
import Credentials from "next-auth/providers/credentials";
import { supabaseAdmin, hasSupabase } from "@/lib/supabase";
import { verifyMagicToken } from "@/lib/magic-link";
import { emailUserId } from "@/lib/email-id";
import { ensureProfile } from "@/lib/supabase";
import { linkedSession } from "@/lib/link-session";
import { saveToken } from "@/lib/connector-tokens";
import { getAutoIngestTargets } from "@/lib/session-ingest";

declare module "next-auth" {
  interface Session {
    accessToken?: string;
    refreshToken?: string;
    provider?: string;
    expiresAt?: number;
    user: DefaultSession["user"] & { id?: string };
  }
}

// Prevent Next.js from inlining env vars at build time.
// We read them at runtime so redeploys pick up new OAuth credentials
// without requiring a clean build.
function env(key: string): string | undefined {
  return process.env[key];
}

const providers = [];

// Google is configured for backend ingestion but hidden from sign-in UI
if (env("GOOGLE_CLIENT_ID") && env("GOOGLE_CLIENT_SECRET")) {
  providers.push(
    Google({
      clientId: env("GOOGLE_CLIENT_ID")!,
      clientSecret: env("GOOGLE_CLIENT_SECRET")!,
      authorization: {
        params: {
          scope:
            "openid email profile https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/gmail.readonly",
          access_type: "offline",
          prompt: "consent",
        },
      },
    })
  );
}

if (env("GITHUB_ID") && env("GITHUB_SECRET")) {
  providers.push(
    GitHub({
      clientId: env("GITHUB_ID")!,
      clientSecret: env("GITHUB_SECRET")!,
      authorization: {
        params: {
          scope: "read:user user:email repo gist read:org",
        },
      },
    })
  );
}

if (env("NOTION_CLIENT_ID") && env("NOTION_CLIENT_SECRET")) {
  providers.push(
    Notion({
      clientId: env("NOTION_CLIENT_ID")!,
      clientSecret: env("NOTION_CLIENT_SECRET")!,
      redirectUri:
        env("NOTION_REDIRECT_URI") ||
        `${env("NEXTAUTH_URL") || "https://qyntra-app.vercel.app"}/api/auth/callback/notion`,
    })
  );
}

// Magic-link Credentials provider — always enabled. Authenticates via signed token.
providers.push(
  Credentials({
    id: "magic",
    name: "Magic Link",
    credentials: {
      token: { label: "Magic token", type: "text" },
    },
    async authorize(creds) {
      const token = creds?.token;
      if (!token || typeof token !== "string") return null;
      const payload = verifyMagicToken(token);
      if (!payload) return null;
      let id = emailUserId(payload.email);
      if (hasSupabase()) {
        try {
          const sb = supabaseAdmin();
          const { data: existing, error } = await sb
            .from("profiles")
            .select("id,email")
            .eq("email", payload.email)
            .maybeSingle();
          // Without the lookup the right account is unknown, so do not sign in.
          if (error) return null;
          id = emailUserId(payload.email, existing);
          if (!existing) {
            await sb.from("profiles").insert({ id, email: payload.email, name: payload.name || null, provider: "email" });
          }
        } catch {
          return null;
        }
      }
      return {
        id,
        email: payload.email,
        name: payload.name || null,
      };
    },
  })
);

export const { handlers, signIn, signOut, auth } = NextAuth({
  trustHost: true,
  providers,
  session: { strategy: "jwt" },
  callbacks: {
    async jwt({ token, account, user }) {
      if (user) {
        token.email = user.email;
      }
      if (account) {
        token.accessToken = account.access_token;
        token.refreshToken = account.refresh_token;
        token.provider = account.provider;
        token.expiresAt = account.expires_at ?? undefined;
        if (account.provider === "magic" && user?.id) {
          token.uid = user.id as string;
        } else {
          // "Connect" on the Sources page adds this provider to the workspace already open.
          const previous = await linkedSession();
          token.uid = (previous?.uid as string) ?? `${account.provider}:${account.providerAccountId}`;
          if (previous) {
            token.email = previous.email;
            token.name = previous.name;
            token.picture = previous.picture;
          }
          try {
            await ensureProfile(token.uid as string, token.email, token.name);
            for (const source of getAutoIngestTargets(account.provider)) {
              if (account.access_token) await saveToken(token.uid as string, source, account.access_token, account.refresh_token);
            }
          } catch (err) {
            console.error("[auth.jwt] could not save the connection", err);
          }
        }
      }
      return token;
    },
    async session({ session, token }) {
      session.accessToken = token.accessToken as string;
      session.refreshToken = token.refreshToken as string;
      session.provider = token.provider as string;
      session.expiresAt = token.expiresAt as number | undefined;
      (session.user as { id?: string }).id = token.uid as string | undefined;
      return session;
    },
    async redirect({ url, baseUrl }) {
      if (url.startsWith("/")) return `${baseUrl}${url}`;
      try {
        if (new URL(url).origin === baseUrl) return url;
      } catch {
        // malformed URL → fall through to safe default
      }
      return `${baseUrl}/onboarding`;
    },
  },
  pages: { signIn: "/signin" },
});
