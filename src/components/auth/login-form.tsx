"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Eye, EyeOff, LogIn } from "lucide-react";

import { AuthCard, Field, Notice } from "@/components/auth/auth-card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { authErrorMessage, signIn } from "@/lib/auth-client";

/**
 * Sign in.
 *
 * `?next=` carries wherever the visitor was heading when they hit a
 * protected action — usually a specific job they tried to save — so signing
 * in returns them to it rather than dumping them on a dashboard.
 *
 * The destination is validated before use: only same-site paths are
 * accepted, so a crafted `?next=https://evil.example` cannot turn this form
 * into an open redirect.
 */

/** Same-origin paths only. Rejects protocol-relative and absolute URLs. */
export function safeNext(value: string | null): string {
  if (!value) return "/dashboard";
  if (!value.startsWith("/")) return "/dashboard";
  if (value.startsWith("//")) return "/dashboard";
  return value;
}

export function LoginForm() {
  const router = useRouter();
  const params = useSearchParams();
  const next = safeNext(params.get("next"));

  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [showPassword, setShowPassword] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const justRegistered = params.get("registered") === "1";
  const justReset = params.get("reset") === "1";

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setBusy(true);

    const { error: failure } = await signIn.email({ email, password });

    if (failure) {
      setError(
        failure.status === 429
          ? "Too many attempts. Wait a minute and try again."
          : authErrorMessage(failure),
      );
      setBusy(false);
      return;
    }

    // Replace, not push: the login page should not sit in history behind the
    // page the user just reached.
    router.replace(next);
    router.refresh();
  }

  return (
    <AuthCard
      title="Welcome back"
      description="Sign in to reach your shortlist and application board."
      footer={
        <>
          New here?{" "}
          <Link
            href={`/signup${next !== "/dashboard" ? `?next=${encodeURIComponent(next)}` : ""}`}
            className="font-medium text-brand-sky hover:underline"
          >
            Create an account
          </Link>
        </>
      }
    >
      {justRegistered && (
        <Notice tone="success" title="Account created">
          Sign in to get started.
        </Notice>
      )}
      {justReset && (
        <Notice tone="success" title="Password updated">
          Use your new password below.
        </Notice>
      )}
      {error && <Notice tone="error">{error}</Notice>}

      <form onSubmit={onSubmit} className="space-y-4">
        <Field label="Email" htmlFor="login-email">
          <Input
            id="login-email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="email"
            required
            placeholder="you@college.edu"
          />
        </Field>

        <Field label="Password" htmlFor="login-password">
          <div className="relative">
            <Input
              id="login-password"
              type={showPassword ? "text" : "password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              required
              className="pr-10"
            />
            <button
              type="button"
              onClick={() => setShowPassword((v) => !v)}
              aria-label={showPassword ? "Hide password" : "Show password"}
              className="absolute inset-y-0 right-0 grid w-10 place-items-center text-muted-2 transition-colors hover:text-foreground"
            >
              {showPassword ? (
                <EyeOff className="size-4" />
              ) : (
                <Eye className="size-4" />
              )}
            </button>
          </div>
        </Field>

        <div className="flex justify-end">
          <Link
            href="/forgot-password"
            className="text-[12.5px] text-muted transition-colors hover:text-foreground"
          >
            Forgot your password?
          </Link>
        </div>

        <Button type="submit" className="w-full" disabled={busy}>
          <LogIn />
          {busy ? "Signing in…" : "Sign in"}
        </Button>
      </form>
    </AuthCard>
  );
}
