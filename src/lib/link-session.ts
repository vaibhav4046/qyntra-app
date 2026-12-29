import { cookies } from "next/headers";
import { decode } from "next-auth/jwt";

/** Set by the Sources page before it starts OAuth: "add this provider to my workspace". */
export const LINK_COOKIE = "qyntra.link";

/**
 * The signed-in session, only when the user asked to connect another provider.
 * Without the cookie, an OAuth sign-in is a new sign-in and never joins an old session.
 */
export async function linkedSession() {
  const jar = await cookies();
  const secret = process.env.AUTH_SECRET;
  if (jar.get(LINK_COOKIE)?.value !== "1" || !secret) return null;
  for (const name of ["__Secure-authjs.session-token", "authjs.session-token"]) {
    // Auth.js splits large session cookies into name.0, name.1, ...
    const value = jar.get(name)?.value ?? [0, 1, 2, 3, 4].map((i) => jar.get(`${name}.${i}`)?.value ?? "").join("");
    if (!value) continue;
    const token = await decode({ token: value, secret, salt: name });
    if (token?.uid) return token;
  }
  return null;
}
