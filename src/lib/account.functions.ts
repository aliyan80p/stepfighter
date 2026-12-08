import { createServerFn } from "@tanstack/react-start";
import { requireVerifiedAuth as requireSupabaseAuth } from "@/lib/mfa-middleware";

/**
 * Self-service account deletion is disabled.
 * Accounts can only be removed by an administrator / support.
 */
export const deleteMyAccount = createServerFn({ method: "POST" })
  .middleware([requireSupabaseAuth])
  .handler(async () => {
    throw new Error("Self-service account deletion is disabled. Please contact support.");
  });
