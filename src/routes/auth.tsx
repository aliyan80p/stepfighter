import { createFileRoute, useNavigate, Link, redirect } from "@tanstack/react-router";
import { useServerFn } from "@tanstack/react-start";
import { useEffect, useState } from "react";
import { supabase } from "@/integrations/supabase/client";
import { isSessionMfaVerified, setPendingOtpRequest } from "@/lib/mfa-client";
import { requestLoginOtp } from "@/lib/mfa.functions";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { z } from "zod";
import { AlertCircle, CheckCircle2, Eye, EyeOff, LoaderCircle, Lock, Stethoscope } from "lucide-react";

export const Route = createFileRoute("/auth")({
  ssr: false,
  beforeLoad: async () => {
    const { data } = await supabase.auth.getSession();
    if (!data.session) return;
    const { data: prof } = await supabase
      .from("profiles")
      .select("mfa_verified_until, mfa_verified_session_id")
      .eq("id", data.session.user.id)
      .maybeSingle();
    throw redirect({ to: isSessionMfaVerified(prof, data.session.access_token) ? "/dashboard" : "/verify-2fa" });
  },
  head: () => ({
    meta: [
      { title: "Sign in — Medical QBank" },
      { name: "description", content: "Sign in to Medical QBank." },
    ],
  }),
  validateSearch: z.object({ mode: z.enum(["signin", "signup", "forgot"]).optional() }),
  component: AuthPage,
});

function AuthPage() {
  const { mode: initialMode } = Route.useSearch();
  const [forgot, setForgot] = useState(initialMode === "forgot");
  const [signupClosedNotice, setSignupClosedNotice] = useState(initialMode === "signup");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [resetSent, setResetSent] = useState<string | null>(null);
  const navigate = useNavigate();
  const requestOtpFn = useServerFn(requestLoginOtp);

  useEffect(() => {
    if (initialMode === "forgot") {
      setForgot(true);
      setSignupClosedNotice(false);
    } else if (initialMode === "signup") {
      setForgot(false);
      setSignupClosedNotice(true);
    } else if (initialMode === "signin") {
      setForgot(false);
      setSignupClosedNotice(false);
    }
  }, [initialMode]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    const cleanEmail = email.trim();
    if (!cleanEmail) {
      setFormError("Please enter your email address.");
      return;
    }
    setLoading(true);
    try {
      const { data, error } = await supabase.auth.signInWithPassword({
        email: cleanEmail,
        password,
      });
      if (error) throw error;

      // Kick off the 6-digit OTP email immediately in parallel with route transition
      // so the code is already on its way before /verify-2fa even mounts.
      setPendingOtpRequest(requestOtpFn());
      navigate({ to: "/verify-2fa" });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Something went wrong";
      setFormError(msg);
    } finally {
      setLoading(false);
    }
  };

  const sendResetEmail = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const cleanEmail = email.trim();
    if (!cleanEmail) {
      setFormError("Enter your email first.");
      return;
    }
    setFormError(null);
    setLoading(true);
    try {
      const { error } = await supabase.auth.resetPasswordForEmail(cleanEmail, {
        redirectTo: `${window.location.origin}/reset-password`,
      });
      if (error) throw error;
      setResetSent(cleanEmail);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Could not send reset email";
      setFormError(msg);
    } finally {
      setLoading(false);
    }
  };

  if (resetSent) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background px-4 py-8">
        <div className="w-full max-w-md overflow-hidden rounded-xl border border-border bg-card shadow-sm">
          <div className="h-1 bg-primary" />
          <div className="p-6 sm:p-8 text-center space-y-4">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400">
              <CheckCircle2 className="h-6 w-6" />
            </div>
            <div>
              <h1 className="text-xl font-semibold">Reset link sent</h1>
              <p className="mt-1.5 text-sm text-muted-foreground">
                If an account exists for <strong className="text-foreground">{resetSent}</strong>, a password reset link is on its way. Check your inbox and spam folder.
              </p>
            </div>
            <div className="pt-2 flex flex-col gap-2">
              <Button
                variant="outline"
                className="w-full"
                onClick={() => {
                  setResetSent(null);
                  setForgot(false);
                }}
              >
                Back to sign in
              </Button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4 py-8">
      <div className="w-full max-w-md">
        <Link to="/" className="flex flex-col items-center mb-6 gap-2">
          <span className="h-12 w-12 rounded-xl bg-primary text-primary-foreground flex items-center justify-center shadow-sm">
            <Stethoscope className="h-6 w-6" />
          </span>
          <span className="text-lg font-bold text-primary">Medical QBank</span>
        </Link>

        <div className="overflow-hidden rounded-xl border border-border bg-card shadow-sm">
          <div className="h-1 bg-primary" />
          <div className="p-6 sm:p-8">
            <h1 className="text-xl font-semibold">
              {forgot ? "Reset password" : "Welcome back"}
            </h1>
            <p className="mt-1 text-sm text-muted-foreground">
              {forgot
                ? "Enter your account email and we'll send you a link to set a new password."
                : "Sign in to continue your USMLE prep."}
            </p>

            {signupClosedNotice && !forgot && (
              <div className="mt-4 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-700 dark:text-amber-300 flex items-start gap-2">
                <Lock className="h-4 w-4 shrink-0 mt-0.5" />
                <span>Public registration is disabled. This platform is private and invite-only.</span>
              </div>
            )}

            {formError && (
              <div className="mt-4 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2.5 text-xs text-destructive flex items-start gap-2">
                <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                <span>{formError}</span>
              </div>
            )}

            {forgot ? (
              <form onSubmit={sendResetEmail} className="space-y-4 mt-5">
                <div className="space-y-1.5">
                  <Label htmlFor="email">Email</Label>
                  <Input
                    id="email"
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    autoComplete="email"
                    placeholder="you@example.com"
                  />
                </div>
                <Button type="submit" className="w-full" disabled={loading}>
                  {loading ? (
                    <span className="inline-flex items-center gap-2">
                      <LoaderCircle className="h-4 w-4 animate-spin" /> Sending…
                    </span>
                  ) : (
                    "Send reset link"
                  )}
                </Button>
                <button
                  type="button"
                  className="w-full text-sm text-muted-foreground hover:text-foreground"
                  onClick={() => {
                    setForgot(false);
                    setFormError(null);
                  }}
                >
                  Back to sign in
                </button>
              </form>
            ) : (
              <form onSubmit={submit} className="space-y-4 mt-5">
                <div className="space-y-1.5">
                  <Label htmlFor="email">Email</Label>
                  <Input
                    id="email"
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    autoComplete="email"
                    placeholder="you@example.com"
                  />
                </div>
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <Label htmlFor="password">Password</Label>
                    <button
                      type="button"
                      className="text-xs text-primary hover:underline"
                      onClick={() => {
                        setForgot(true);
                        setFormError(null);
                      }}
                    >
                      Forgot password?
                    </button>
                  </div>
                  <div className="relative">
                    <Input
                      id="password"
                      type={showPassword ? "text" : "password"}
                      required
                      minLength={8}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      autoComplete="current-password"
                      className="pr-10"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      className="absolute inset-y-0 right-0 flex items-center px-3 text-muted-foreground hover:text-foreground"
                      aria-label={showPassword ? "Hide password" : "Show password"}
                    >
                      {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                    </button>
                  </div>
                </div>

                <Button type="submit" className="w-full" disabled={loading}>
                  {loading ? (
                    <span className="inline-flex items-center gap-2">
                      <LoaderCircle className="h-4 w-4 animate-spin" />
                      Signing in…
                    </span>
                  ) : (
                    "Sign in"
                  )}
                </Button>
              </form>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
