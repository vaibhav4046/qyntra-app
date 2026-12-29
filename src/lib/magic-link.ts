import { createHmac, timingSafeEqual } from "crypto";

/** The signing secret. In production there is no fallback: without a secret, no link is made or accepted. */
function secret(): string {
  const configured = process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET;
  if (configured) return configured;
  if (process.env.NODE_ENV === "production") throw new Error("AUTH_SECRET is not set");
  return "local-development-only";
}

function sign(body: string): string {
  return createHmac("sha256", secret()).update(body).digest("base64url");
}

export interface MagicPayload {
  email: string;
  name?: string;
  /** unix-ms expiry */
  exp: number;
}

/** Generate signed magic-link token. Valid for `ttlMs` (default 1h). */
export function signMagicToken(payload: Omit<MagicPayload, "exp">, ttlMs = 60 * 60 * 1000): string {
  const full: MagicPayload = { ...payload, exp: Date.now() + ttlMs };
  const body = Buffer.from(JSON.stringify(full)).toString("base64url");
  return `${body}.${sign(body)}`;
}

export function verifyMagicToken(token: string): MagicPayload | null {
  try {
    const [body, sig] = token.split(".");
    if (!body || !sig) return null;
    const expected = Buffer.from(sign(body));
    const given = Buffer.from(sig);
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as MagicPayload;
    if (!payload?.email || !payload.exp || payload.exp < Date.now()) return null;
    return payload;
  } catch {
    return null;
  }
}
