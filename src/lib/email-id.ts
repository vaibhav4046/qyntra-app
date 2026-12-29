import { createHash } from "crypto";

/**
 * Account id for email sign-in. An existing email account keeps its id, so its files stay with it.
 * A new one gets a hash of the whole address.
 */
export function emailUserId(email: string, existing?: { id: string; email?: string | null } | null): string {
  if (existing?.id.startsWith("email:")) return existing.id;
  return `email:${createHash("sha256").update(email).digest("hex").slice(0, 32)}`;
}
