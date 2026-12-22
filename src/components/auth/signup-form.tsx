"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Eye, EyeOff, Loader2, UserPlus } from "lucide-react";

import { AuthCard, Field, Notice } from "@/components/auth/auth-card";
import { PasswordRequirements } from "@/components/auth/password-requirements";
import { safeNext } from "@/components/auth/login-form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useCooldown } from "@/hooks/use-cooldown";
import {
  authErrorMessage,
  formatWait,
  retryAfterSeconds,
  signUp,
} from "@/lib/auth-client";
import { passwordError, passwordIsValid } from "@/lib/password-rules";

/**
 * Sign up.
 *
 * Client-side validation here is courtesy, not enforcement — the same rules
 * run server-side in Better Auth, so a request that skips this form is
 * rejected identically. The rules themselves come from
 * `lib/password-rules`, which the server config imports too, so the
 * checklist cannot promise something the server will then refuse.
 *
 * ## Failure is not one thing
 *
 * A live test on 2026-12-22 failed for three of five testers, who saw
 * "Too many sign-ups from this network. Try again in an hour." with the
 * button still live and nothing to do. Three separate faults:
 *
 *  - The hour was hardcoded. The server says how long in `X-Retry-After`
 *    and the form ignored it.
 *  - The button stayed enabled, so the obvious response — press it again —
 *    was both useless and another request against the same bucket.
 *  - Every non-429 failure collapsed into one sentence.
 *
 * So a 429 now starts a countdown from the server's own number, the
 * submit control reflects it, and the other failures are told apart by
 * `authErrorMessage`. When the server does not say how long, the form
 * says that instead of inventing a number.
 */

/** Cheap structural check. Real validation is the server's job. */
function emailLooksValid(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

type Status =
  | { kind: "idle" }
  | { kind: "submitting" }
  /** Refused, and we know for how long. */
  | { kind: "cooling" }
  /** Refused for throttling, with no duration given. */
  | { kind: "throttled-unknown" }
  | { kind: "error"; message: string }
  | { kind: "success" };

export function SignupForm() {
  const router = useRouter();
  const params = useSearchParams();
  const next = safeNext(params.get("next"));

  const [name, setName] = React.useState("");
  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [showPassword, setShowPassword] = React.useState(false);
  const [status, setStatus] = React.useState<Status>({ kind: "idle" });
  const [fieldErrors, setFieldErrors] = React.useState<
    Partial<Record<"name" | "email" | "password", string>>
  >({});

  const cooldown = useCooldown();

  /*
   * One in-flight request at a time, enforced outside React state.
   *
   * `status` is the thing rendered, and a second submit can arrive — a
   * double tap, or Enter in a field while the button is already pressed —
   * before React has re-rendered with it. A ref is read synchronously and
   * closes that window; the disabled button is the visible half of the
   * same guard, not the whole of it.
   */
  const inFlight = React.useRef(false);

  /*
   * The cooldown ending is what re-enables the form, and it is derived
   * rather than stored: `cooling` stops being true the moment the
   * countdown reaches zero, with no effect to synchronise and no second
   * copy of the state to go stale. Nothing polls the server to ask
   * whether the wait is over — the server already said how long.
   */
  const busy = status.kind === "submitting";
  const cooling = status.kind === "cooling" && cooldown.active;
  const blocked = busy || cooling || status.kind === "success";

  function validate() {
    const errors: typeof fieldErrors = {};
    if (!name.trim()) errors.name = "What should we call you?";
    if (!email.trim()) {
      errors.email = "Enter your email address.";
    } else if (!emailLooksValid(email)) {
      errors.email = "That doesn't look like an email address.";
    }
    const bad = passwordError(password);
    if (bad) errors.password = bad;

    setFieldErrors(errors);
    return Object.keys(errors).length === 0;
  }

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault();

    // Both halves of the duplicate-submission guard.
    if (inFlight.current || blocked) return;

    if (!validate()) {
      setStatus({ kind: "idle" });
      return;
    }

    inFlight.current = true;
    setStatus({ kind: "submitting" });

    /*
     * The response object is captured from the error hook because the
     * retry duration lives in a header, and the `{ data, error }` the
     * client returns carries only a status code.
     */
    let response: Response | null = null;

    const { error: failure } = await signUp.email(
      {
        name: name.trim(),
        email: email.trim().toLowerCase(),
        password,
        callbackURL: next,
      },
      {
        onError: (context: { response: Response }) => {
          response = context.response;
        },
      },
    );

    inFlight.current = false;

    if (failure) {
      if (failure.status === 429) {
        const wait = retryAfterSeconds(response);
        if (wait === null) {
          // Truthful rather than invented. No countdown is shown because
          // there is no number to count down from.
          setStatus({ kind: "throttled-unknown" });
        } else {
          cooldown.start(wait);
          setStatus({ kind: "cooling" });
        }
        return;
      }

      setStatus({ kind: "error", message: authErrorMessage(failure) });
      return;
    }

    /*
     * Held in the success state rather than falling back to idle, so the
     * button cannot be pressed again during the navigation that follows.
     * Better Auth signs the user in on sign-up, so this goes straight to
     * onboarding rather than bouncing through the login page.
     */
    setStatus({ kind: "success" });
    router.replace(`/onboarding?next=${encodeURIComponent(next)}`);
    router.refresh();
  }

  /** Editing after a plain error clears it; a cooldown is the server's. */
  function edited<T>(setter: (value: T) => void) {
    return (value: T) => {
      setter(value);
      if (status.kind === "error") setStatus({ kind: "idle" });
    };
  }

  const banner = (() => {
    if (cooling) {
      return (
        <Notice tone="error" title="Too many sign-ups from this network">
          Sign-ups are limited per network, and this one has reached its
          limit — most likely because several people here signed up at once.
          You can try again in{" "}
          <strong className="font-semibold text-foreground">
            {formatWait(cooldown.remaining)}
          </strong>
          . Your details are kept, so you only have to press the button.
        </Notice>
      );
    }
    if (status.kind === "throttled-unknown") {
      return (
        <Notice tone="error" title="Too many sign-ups from this network">
          Sign-ups are limited per network and this one has reached its
          limit. The server did not say how long the wait is, so try again
          in a few minutes — your details are kept.
        </Notice>
      );
    }
    if (status.kind === "error") {
      return <Notice tone="error">{status.message}</Notice>;
    }
    if (status.kind === "success") {
      return (
        <Notice tone="success" title="Account created">
          Taking you to the next step…
        </Notice>
      );
    }
    return null;
  })();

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
      {banner}

      <form onSubmit={onSubmit} noValidate className="space-y-4">
        <Field label="Full name" htmlFor="signup-name" error={fieldErrors.name}>
          <Input
            id="signup-name"
            name="name"
            value={name}
            onChange={(e) => edited(setName)(e.target.value)}
            autoComplete="name"
            autoCapitalize="words"
            placeholder="Enter your full name"
          />
        </Field>

        <Field
          label="Email"
          htmlFor="signup-email"
          hint="Any email address you can open — this is where sign-in and alerts go."
          error={fieldErrors.email}
        >
          <Input
            id="signup-email"
            name="email"
            type="email"
            inputMode="email"
            value={email}
            onChange={(e) => edited(setEmail)(e.target.value)}
            autoComplete="email"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            /*
             * Was "you@college.edu", which read as a requirement. Nothing
             * server-side restricts the domain, and a tester who does not
             * have a college address should not have to guess that.
             */
            placeholder="Enter your email"
          />
        </Field>

        <Field
          label="Password"
          htmlFor="signup-password"
          error={fieldErrors.password}
          describedBy="signup-password-rules"
        >
          <div className="relative">
            <Input
              id="signup-password"
              name="new-password"
              type={showPassword ? "text" : "password"}
              value={password}
              onChange={(e) => edited(setPassword)(e.target.value)}
              autoComplete="new-password"
              className="pr-10"
            />
            <button
              type="button"
              onClick={() => setShowPassword((v) => !v)}
              // A toggle, so it is announced as pressed or not rather than
              // as two different buttons appearing and disappearing.
              aria-pressed={showPassword}
              aria-controls="signup-password"
              aria-label={showPassword ? "Hide password" : "Show password"}
              className="absolute inset-y-0 right-0 grid w-10 place-items-center rounded-r-xl text-muted transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
            >
              {showPassword ? (
                <EyeOff className="size-4" aria-hidden="true" />
              ) : (
                <Eye className="size-4" aria-hidden="true" />
              )}
            </button>
          </div>
        </Field>

        <PasswordRequirements id="signup-password-rules" password={password} />

        <Button
          type="submit"
          className="w-full"
          disabled={blocked}
          // Announced to assistive technology, and the reason is the
          // visible banner above rather than a silent disabled control.
          aria-disabled={blocked}
        >
          {busy ? (
            <>
              <Loader2 className="animate-spin" aria-hidden="true" />
              Creating account…
            </>
          ) : cooling ? (
            <>Try again in {formatWait(cooldown.remaining)}</>
          ) : status.kind === "success" ? (
            <>Account created</>
          ) : (
            <>
              <UserPlus aria-hidden="true" />
              Create account
            </>
          )}
        </Button>

        {/*
          The password rules are satisfied but the button is held by a
          cooldown — said out loud, because a disabled primary action with
          no stated reason is the thing that made testers give up.
        */}
        {cooling && passwordIsValid(password) && (
          <p className="text-center text-[11.5px] text-muted" role="status">
            Nothing you entered is wrong — the wait is a network limit.
          </p>
        )}

        <p className="text-center text-[11.5px] leading-relaxed text-muted">
          We store your email to sign you in and your profile to work out
          eligibility. Nothing is shared with employers — applications happen
          on their own sites.
        </p>
      </form>
    </AuthCard>
  );
}
