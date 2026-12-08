import { createMiddleware } from "@tanstack/react-start";
import { requireSupabaseAuth } from "@/integrations/supabase/auth-middleware";

const MFA_CACHE_TTL_MS = 60 * 1000;
const mfaCache = new Map<string, { until: number; cachedAt: number }>();

export function setMfaCacheVerified(userId: string, untilMs: number) {
  mfaCache.set(userId, { until: untilMs, cachedAt: Date.now() });
}

export function clearMfaCache(userId: string) {
  mfaCache.delete(userId);
}

/**
 * Server middleware that enforces both a valid Supabase JWT (via requireSupabaseAuth)
 * AND a completed 2FA email OTP challenge (`profiles.mfa_verified_until > now()`).
 * Blocks direct API calls made with a pre-2FA session token.
 */
export const requireVerifiedAuth = createMiddleware({ type: "function" })
  .middleware([requireSupabaseAuth])
  .server(async ({ next, context }) => {
    const now = Date.now();
    const hit = mfaCache.get(context.userId);
    if (hit && now - hit.cachedAt < MFA_CACHE_TTL_MS && hit.until > now) {
      return next();
    }

    const { data, error } = await context.supabase
      .from("profiles")
      .select("mfa_verified_until")
      .eq("id", context.userId)
      .maybeSingle();

    const until = data?.mfa_verified_until ? new Date(data.mfa_verified_until).getTime() : 0;
    if (error || until <= now) {
      mfaCache.delete(context.userId);
      throw new Error("MFA_REQUIRED: Two-factor verification required");
    }

    if (mfaCache.size >= 500) {
      const oldest = mfaCache.keys().next().value;
      if (oldest !== undefined) mfaCache.delete(oldest);
    }
    mfaCache.set(context.userId, { until, cachedAt: now });
    return next();
  });
