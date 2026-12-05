"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { KeyRound, Mail } from "lucide-react";

import { AuthCard, Field, Notice } from "@/components/auth/auth-card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  authErrorMessage,
  requestPasswordReset,
  resetPassword,
} from "@/lib/auth-client";

const MIN_PASSWORD = 8;

/**
 * Request a reset link.
 *
 * The response is identical whether or not the address has an account. That
 * is the whole point: a form that says "no such user" is a free account
 * directory for anyone who wants one.
 */
export function ForgotPasswordForm() {
  const [email, setEmail] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [sent, setSent] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setBusy(true);

    const { error: failure } = await requestPasswordReset({
      email: email.trim().toLowerCase(),
      redirectTo: "/reset-password",
    });

    setBusy(false);

    // A server failure must not be reported as "check your email" — the
    // user would wait for a message that was never generated.
    if (failure && (failure.status === 429 || failure.status >= 500)) {
      setError(authErrorMessage(failure));
      return;
    }

    // Any other outcome, including an unknown address, reports success.
    setSent(true);
  }

  if (sent) {
    return (
      <AuthCard
        title="Check your email"
        footer={
          <Link
            href="/login"
            className="font-medium text-brand-sky hover:underline"
          >
            Back to sign in
          </Link>
        }
      >
        <Notice tone="success" title="If that address has an account…">
          …a reset link is on its way. It expires in an hour.
        </Notice>

        {/* Said plainly, because the alternative is a user waiting for an
            email that is never going to arrive. */}
        <Notice tone="info" title="Heads up — this build has no mail provider">
          Reset links are printed to the server log rather than sent. Ask
          whoever runs this instance, or check the terminal running it.
        </Notice>
      </AuthCard>
    );
  }

  return (
    <AuthCard
      title="Forgot your password?"
      description="Enter your email and we'll send a link to set a new one."
      footer={
        <Link
          href="/login"
          className="font-medium text-brand-sky hover:underline"
        >
          Back to sign in
        </Link>
      }
    >
      {error && <Notice tone="error">{error}</Notice>}

      <form onSubmit={onSubmit} className="space-y-4">
        <Field label="Email" htmlFor="forgot-email">
          <Input
            id="forgot-email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="email"
            required
            placeholder="you@college.edu"
          />
        </Field>

        <Button type="submit" className="w-full" disabled={busy}>
          <Mail />
          {busy ? "Sending…" : "Send reset link"}
        </Button>
      </form>
    </AuthCard>
  );
}

/* -------------------------------------------------------------------------- */

/** Set a new password from a one-time token. */
export function ResetPasswordForm() {
  const router = useRouter();
  const params = useSearchParams();
  const token = params.get("token");
  const linkError = params.get("error");

  const [password, setPassword] = React.useState("");
  const [confirm, setConfirm] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  // Better Auth redirects here with ?error=INVALID_TOKEN when the link is
  // stale, so an expired link gets a real explanation rather than a form
  // that fails on submit.
  if (!token || linkError) {
    return (
      <AuthCard
        title="That link won't work"
        footer={
          <Link
            href="/forgot-password"
            className="font-medium text-brand-sky hover:underline"
          >
            Request a new link
          </Link>
        }
      >
        <Notice tone="error" title="Expired or already used">
          Reset links last an hour and work once. Request a fresh one.
        </Notice>
      </AuthCard>
    );
  }

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);

    if (password.length < MIN_PASSWORD) {
      setError(`Passwords need at least ${MIN_PASSWORD} characters.`);
      return;
    }
    if (password !== confirm) {
      setError("Those two passwords don't match.");
      return;
    }

    setBusy(true);
    const { error: failure } = await resetPassword({
      newPassword: password,
      token: token!,
    });

    if (failure) {
      setError(authErrorMessage(failure));
      setBusy(false);
      return;
    }

    router.replace("/login?reset=1");
  }

  return (
    <AuthCard title="Choose a new password">
      {error && <Notice tone="error">{error}</Notice>}

      <form onSubmit={onSubmit} className="space-y-4">
        <Field
          label="New password"
          htmlFor="reset-password"
          hint={`${MIN_PASSWORD} characters or more.`}
        >
          <Input
            id="reset-password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoComplete="new-password"
            required
          />
        </Field>

        <Field label="Confirm new password" htmlFor="reset-confirm">
          <Input
            id="reset-confirm"
            type="password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            autoComplete="new-password"
            required
          />
        </Field>

        <Button type="submit" className="w-full" disabled={busy}>
          <KeyRound />
          {busy ? "Saving…" : "Set new password"}
        </Button>
      </form>
    </AuthCard>
  );
}
