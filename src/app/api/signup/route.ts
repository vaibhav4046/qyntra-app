import { signMagicToken } from "@/lib/magic-link";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function sendMagicEmail(apiKey: string, email: string, link: string): Promise<boolean> {
  const from = process.env.RESEND_FROM || "Qyntra <onboarding@resend.dev>";
  try {
    const html = `
      <div style="font-family:system-ui,sans-serif;max-width:480px;margin:0 auto;padding:32px 24px;background:#0d0e11;color:#f4f4f5;border-radius:12px;">
        <h2 style="font-size:22px;margin:0 0 16px;color:#ff5b1f">Qyntra · Sign-in link</h2>
        <p style="font-size:14px;line-height:1.6;color:#b8bcc4">Click the button below to open your workspace. Valid 1 hour.</p>
        <a href="${link}" style="display:inline-block;margin-top:16px;padding:14px 24px;background:#ff5b1f;color:#fff;text-decoration:none;border-radius:8px;font-weight:600">Open my workspace →</a>
        <p style="font-size:11px;color:#71757e;margin-top:24px">If you didn't request this, ignore.</p>
      </div>
    `;
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from, to: email, subject: "Your Qyntra sign-in link", html }),
    });
    return r.ok;
  } catch {
    return false;
  }
}

/** The address put in emails comes from configuration, never from request headers the caller controls. */
function appUrl(req: Request): string {
  const configured = process.env.NEXTAUTH_URL || process.env.AUTH_URL;
  if (configured) return configured.replace(/\/$/, "");
  return process.env.NODE_ENV === "production" ? "https://qyntra-app.vercel.app" : new URL(req.url).origin;
}

/**
 * Sends a sign-in link to the address. The link goes to the inbox only: holding it is the proof of
 * ownership. The account itself is created when the link is used (src/lib/auth.ts).
 */
export async function POST(req: Request) {
  let body: { email?: string; name?: string };
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "Invalid body" }, { status: 400 });
  }
  const email = (body.email || "").trim().toLowerCase();
  const name = (body.name || "").trim().slice(0, 80) || undefined;
  if (!EMAIL_RE.test(email)) return Response.json({ error: "Invalid email." }, { status: 400 });

  const apiKey = process.env.RESEND_API_KEY;
  const local = process.env.NODE_ENV !== "production";
  if (!apiKey && !local) {
    return Response.json({ error: "Email sign-in is not available. Use another sign-in option." }, { status: 503 });
  }

  try {
    const token = signMagicToken({ email, name });
    const magicLink = `${appUrl(req)}/signin/magic?token=${encodeURIComponent(token)}`;
    // Local development without email delivery: show the link on the page.
    if (!apiKey) return Response.json({ ok: true, magicLink, message: "Local development: open the link." });
    if (!(await sendMagicEmail(apiKey, email, magicLink))) {
      return Response.json({ error: "Could not send the email. Try again later." }, { status: 502 });
    }
    return Response.json({ ok: true, message: "Check your inbox for a sign-in link." });
  } catch {
    return Response.json({ error: "Email sign-in is not available." }, { status: 503 });
  }
}
