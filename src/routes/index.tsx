import { createFileRoute, redirect } from "@tanstack/react-router";
import { supabase } from "@/integrations/supabase/client";
import { isSessionMfaVerified } from "@/lib/mfa-client";

export const Route = createFileRoute("/")({
  ssr: false,
  beforeLoad: async () => {
    const { data } = await supabase.auth.getSession();
    if (!data.session) {
      throw redirect({ to: "/auth" });
    }
    const { data: prof } = await supabase
      .from("profiles")
      .select("mfa_verified_until, mfa_verified_session_id")
      .eq("id", data.session.user.id)
      .maybeSingle();
    throw redirect({ to: isSessionMfaVerified(prof, data.session.access_token) ? "/dashboard" : "/verify-2fa" });
  },
  head: () => ({
    meta: [{ title: "Medical QBank" }],
  }),
  component: () => null,
});
