import { createFileRoute, redirect } from "@tanstack/react-router";
import { supabase } from "@/integrations/supabase/client";

export const Route = createFileRoute("/")({
  ssr: false,
  beforeLoad: async () => {
    const { data } = await supabase.auth.getSession();
    if (!data.session) {
      throw redirect({ to: "/auth" });
    }
    const { data: prof } = await supabase
      .from("profiles")
      .select("mfa_verified_until")
      .eq("id", data.session.user.id)
      .maybeSingle();
    const until = prof?.mfa_verified_until ? new Date(prof.mfa_verified_until).getTime() : 0;
    throw redirect({ to: until > Date.now() ? "/dashboard" : "/verify-2fa" });
  },
  head: () => ({
    meta: [{ title: "Medical QBank" }],
  }),
  component: () => null,
});
