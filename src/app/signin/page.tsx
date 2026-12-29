import { Suspense } from "react";
import { SignInClient } from "./signin-client";

// Server component: it reads which sign-in options are configured and passes
// only yes/no values to the browser, never the keys.
export default function SignInPage() {
  const set = (key: string) => Boolean(process.env[key]?.trim());
  // Google is left out on purpose (see src/lib/auth.ts).
  const oauth = [
    set("GITHUB_ID") && set("GITHUB_SECRET") && { id: "github", name: "GitHub" },
    set("NOTION_CLIENT_ID") && set("NOTION_CLIENT_SECRET") && { id: "notion", name: "Notion" },
  ].filter((p): p is { id: string; name: string } => Boolean(p));
  const emailEnabled = set("RESEND_API_KEY") || process.env.NODE_ENV !== "production";

  return (
    <Suspense fallback={<div className="min-h-screen bg-black" />}>
      <SignInClient oauth={oauth} emailEnabled={emailEnabled} />
    </Suspense>
  );
}
