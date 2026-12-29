import { signIn } from "next-auth/react";

/**
 * Start an OAuth sign-in. Auth.js v5 beta.31 signIn() uses a broken GET redirect,
 * so POST a form to /api/auth/signin/{provider} instead.
 */
export function startOAuth(providerId: string, callbackUrl: string, connect = false) {
  // With the cookie, the provider joins the open workspace (src/lib/link-session.ts).
  document.cookie = `qyntra.link=${connect ? "1" : ""}; Max-Age=${connect ? 600 : 0}; Path=/; SameSite=Lax; Secure`;
  fetch("/api/auth/csrf", { credentials: "include" })
    .then((r) => r.json())
    .then(({ csrfToken }) => {
      const form = document.createElement("form");
      form.method = "POST";
      form.action = `/api/auth/signin/${providerId}`;
      form.style.display = "none";
      for (const [name, value] of [["callbackUrl", callbackUrl], ["csrfToken", csrfToken]]) {
        const input = document.createElement("input");
        input.type = "hidden";
        input.name = name;
        input.value = value;
        form.appendChild(input);
      }
      document.body.appendChild(form);
      form.submit();
    })
    .catch(() => signIn(providerId, { callbackUrl }));
}
