"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Eye, EyeOff, UserPlus } from "lucide-react";

import { AuthCard, Field, Notice } from "@/components/auth/auth-card";
import { safeNext } from "@/components/auth/login-form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { authErrorMessage, signUp } from "@/lib/auth-client";

/**
 * Sign up.
 *
 * Client-side validation here is courtesy, not enforcement — the same rules
 * run server-side in Better Auth, so a request that skips this form is
 * rejected identically.
 */

const MIN_PASSWORD = 8;

/** Cheap structural check. Real validation is the server's job. */
function emailLooksValid(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

export function SignupForm() {
  const router = useRouter();
  const params = useSearchParams();
  const next = safeNext(params.get("next"));

  const [name, setName] = React.useState("");
  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [showPassword, setShowPassword] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = React.useState<
    Partial<Record<"name" | "email" | "password", string>>
  >({});

  function validate() {
    const errors: typeof fieldErrors = {};
    if (!name.trim()) errors.name = "What should we call you?";
    if (!emailLooksValid(email)) errors.email = "That doesn't look like an email.";
    if (password.length < MIN_PASSWORD) {
      errors.password = `At least ${MIN_PASSWORD} characters.`;
    }
    setFieldErrors(errors);
    return Object.keys(errors).length === 0;
  }

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    if (!validate()) return;

    setBusy(true);

    const { error: failure } = await signUp.email({
      name: name.trim(),
      email: email.trim().toLowerCase(),
      password,
      callbackURL: next,
    });

    if (failure) {
      setError(
        failure.status === 429
          ? "Too many sign-ups from this network. Try again in an hour."
          : authErrorMessage(failure),
      );
      setBusy(false);
      return;
    }

    // Better Auth signs the user in on sign-up, so go straight to onboarding
    // rather than bouncing through the login page.
    router.replace(`/onboarding?next=${encodeURIComponent(next)}`);
    router.refresh();
  }

  return (
    <AuthCard
      title="Create your account"
      description="Save jobs, track applications and see what you're actually eligible for."
      footer={
        <>
          Already have one?{" "}
          <Link
            href={`/login${next !== "/dashboard" ? `?next=${encodeURIComponent(next)}` : ""}`}
            className="font-medium text-brand-sky hover:underline"
          >
            Sign in
          </Link>
        </>
      }
    >
      {error && <Notice tone="error">{error}</Notice>}

      <form onSubmit={onSubmit} noValidate className="space-y-4">
        <Field label="Full name" htmlFor="signup-name" error={fieldErrors.name}>
          <Input
            id="signup-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoComplete="name"
            placeholder="Riya Sharma"
          />
        </Field>

        <Field label="Email" htmlFor="signup-email" error={fieldErrors.email}>
          <Input
            id="signup-email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoComplete="email"
            placeholder="you@college.edu"
          />
        </Field>

        <Field
          label="Password"
          htmlFor="signup-password"
          hint={`${MIN_PASSWORD} characters or more. A short phrase beats a clever word.`}
          error={fieldErrors.password}
        >
          <div className="relative">
            <Input
              id="signup-password"
              type={showPassword ? "text" : "password"}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="new-password"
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

        <Button type="submit" className="w-full" disabled={busy}>
          <UserPlus />
          {busy ? "Creating account…" : "Create account"}
        </Button>

        <p className="text-center text-[11.5px] leading-relaxed text-muted-2">
          We store your email to sign you in and your profile to work out
          eligibility. Nothing is shared with employers — applications happen
          on their own sites.
        </p>
      </form>
    </AuthCard>
  );
}
