/**
 * Client/shared helper to read the Supabase Auth `session_id` claim from a JWT
 * access token so 2FA verification is bound to the exact login session.
 * Every new sign-in gets a fresh `session_id`, requiring a fresh 2FA code,
 * while token refreshes within the same session preserve `session_id`.
 */
export function getSessionIdFromToken(accessToken: string | null | undefined): string {
  if (!accessToken) return "";
  try {
    const parts = accessToken.split(".");
    if (parts.length !== 3) return "";
    const b64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4);
    const json =
      typeof atob === "function"
        ? atob(padded)
        : Buffer.from(padded, "base64").toString("utf8");
    const payload = JSON.parse(json) as { session_id?: unknown };
    return typeof payload.session_id === "string" ? payload.session_id : "";
  } catch {
    return "";
  }
}

export function isSessionMfaVerified(
  profile: { mfa_verified_until?: string | null; mfa_verified_session_id?: string | null } | null | undefined,
  accessToken: string | null | undefined,
): boolean {
  if (!profile?.mfa_verified_until || !profile?.mfa_verified_session_id) return false;
  const sessionId = getSessionIdFromToken(accessToken);
  if (!sessionId) return false;
  const until = new Date(profile.mfa_verified_until).getTime();
  return until > Date.now() && profile.mfa_verified_session_id === sessionId;
}

/** Shared in-flight OTP dispatch promise so auth.tsx can pre-fire requestLoginOtp() before navigating to /verify-2fa. */
let pendingOtpPromise: Promise<{ sent: boolean; maskedEmail: string }> | null = null;

export function setPendingOtpRequest(p: Promise<{ sent: boolean; maskedEmail: string }>) {
  pendingOtpPromise = p;
}

export function consumePendingOtpRequest(): Promise<{ sent: boolean; maskedEmail: string }> | null {
  const p = pendingOtpPromise;
  pendingOtpPromise = null;
  return p;
}
