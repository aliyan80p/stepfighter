import { createMiddleware } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

const MFA_CACHE_TTL_MS = 60 * 1000;
const mfaCache = new Map<string, { until: number; sessionId: string; cachedAt: number }>();

export function setMfaCacheVerified(userId: string, untilMs: number, sessionId: string) {
  if (!sessionId) return;
  mfaCache.set(userId, { until: untilMs, sessionId, cachedAt: Date.now() });
}

export function clearMfaCache(userId: string) {
  mfaCache.delete(userId);
}

/**
 * Server middleware that enforces both a valid Supabase JWT (via requireSupabaseAuth)
 * AND a completed 2FA email OTP challenge bound to the CURRENT login session
 * (`profiles.mfa_verified_until > now()` AND `profiles.mfa_verified_session_id === claims.session_id`).
 * Every new sign-in gets a new `session_id` and must complete 2FA before calling any API.
 */
export const requireVerifiedAuth = createMiddleware({ type: "function" })
  .middleware([requireSupabaseAuth])
  .server(async ({ next, context }) => {
    const now = Date.now();
    const sessionId =
      typeof (context.claims as Record<string, unknown> | undefined)?.session_id === "string"
        ? String((context.claims as Record<string, unknown>).session_id)
        : "";
    if (!sessionId) {
      throw new Error("MFA_REQUIRED: Two-factor verification required");
    }

    const hit = mfaCache.get(context.userId);
    if (hit && now - hit.cachedAt < MFA_CACHE_TTL_MS && hit.until > now && hit.sessionId === sessionId) {
      return next();
    }

    const { data, error } = await context.supabase
      .from("profiles")
      .select("mfa_verified_until, mfa_verified_session_id")
      .eq("id", context.userId)
      .maybeSingle();

    const until = data?.mfa_verified_until ? new Date(data.mfa_verified_until).getTime() : 0;
    const verifiedSid = data?.mfa_verified_session_id ?? "";
    if (error || until <= now || verifiedSid !== sessionId) {
      mfaCache.delete(context.userId);
      throw new Error("MFA_REQUIRED: Two-factor verification required");
    }

    if (mfaCache.size >= 500) {
      const oldest = mfaCache.keys().next().value;
      if (oldest !== undefined) mfaCache.delete(oldest);
    }
    mfaCache.set(context.userId, { until, sessionId, cachedAt: now });
    return next();
  });
