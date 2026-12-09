import { api } from "../../../lib/api";
import { clearCache } from "../../../lib/cache";
import { useServerValue } from "../../../lib/useServerValue";
import type { EmailStart, Me } from "../types";

export function useMe() {
  // Last known answer first (drawn at once), then the server's, retried until it answers.
  const { value: me, error, refresh } = useServerValue<Me>("/api/auth/me", "me");
  return { me, error, refresh };
}

export async function signOut() {
  await api("/api/auth/logout", { method: "POST" });
  clearCache();
  window.location.assign("/");
}

export async function devSignIn(email: string) {
  await api("/api/auth/dev-login", { method: "POST", json: { email } });
}

export function googleSignInUrl(next: string = "/") {
  return `/api/auth/google/start?next=${encodeURIComponent(next)}`;
}

export function githubSignInUrl(next: string = "/") {
  return `/api/auth/github/start?next=${encodeURIComponent(next)}`;
}

export async function sendEmailCode(email: string, lang: string) {
  return api<EmailStart>("/api/auth/email/start", { method: "POST", json: { email, lang } });
}

export async function emailSignIn(email: string, code: string) {
  await api("/api/auth/email/verify", { method: "POST", json: { email, code } });
}
