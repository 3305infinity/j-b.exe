import "server-only";

/**
 * Outbound email.
 *
 * A transport seam with two implementations behind it:
 *
 *   * `console` (the default) prints the whole message, including the
 *     one-time link, to the server log. Development stays usable and fully
 *     testable without an account anywhere, and nothing ever pretends a
 *     message reached an inbox.
 *
 *   * `smtp` actually sends, over any SMTP server. SMTP rather than a
 *     provider SDK on purpose: it is the one interface every provider
 *     offers, so this works with a free Brevo, Resend, Mailgun or Gmail
 *     app-password account without the code knowing which, and switching
 *     provider is an environment change rather than a code change.
 *
 * Callers must never tell the user "check your inbox" unless
 * `emailDeliveryConfigured()` is true — see the auth routes, which word
 * their responses around exactly this.
 *
 * ## Configuration
 *
 *     EMAIL_TRANSPORT=smtp
 *     SMTP_URL=smtps://user:pass@smtp.example.com:465   (or the parts below)
 *     SMTP_HOST=  SMTP_PORT=  SMTP_USER=  SMTP_PASSWORD=  SMTP_SECURE=
 *     EMAIL_FROM="J*B Finder <alerts@yourdomain>"
 *
 * Credentials are read from the environment and never logged. The error
 * path below is careful about this: SMTP servers habitually echo the
 * username back in rejection messages, so transport errors are scrubbed
 * before they are stored or printed.
 */

export interface OutboundEmail {
  to: string;
  subject: string;
  /** Plain text. The links must be usable without HTML rendering. */
  text: string;
  /**
   * Optional HTML alternative. Always sent alongside `text`, never
   * instead of it — a digest has to be readable in a plain-text client.
   */
  html?: string;
}

export interface EmailTransport {
  readonly name: string;
  /** True when a message actually leaves this machine. */
  readonly delivers: boolean;
  send(message: OutboundEmail): Promise<void>;
}

/**
 * Writes the message to the server log.
 *
 * Deliberately prints the whole body, because the body is where the one-time
 * link lives and the log is the only place anyone can read it.
 */
const consoleTransport: EmailTransport = {
  name: "console",
  delivers: false,
  async send(message) {
    console.log(
      [
        "",
        "──────────────────────────────────────────────────────────────",
        "  EMAIL NOT SENT — no provider configured. Printed instead.",
        `  To:      ${message.to}`,
        `  Subject: ${message.subject}`,
        "──────────────────────────────────────────────────────────────",
        message.text,
        "──────────────────────────────────────────────────────────────",
        "",
      ].join("\n"),
    );
  },
};

/* -------------------------------------------------------------------------- */
/*                                    SMTP                                    */
/* -------------------------------------------------------------------------- */

/**
 * Strips anything credential-shaped out of a transport error.
 *
 * SMTP rejections routinely quote the envelope back — "535 5.7.8 Username
 * and Password not accepted for alerts@example.com" — and these strings are
 * written to NotificationDelivery.lastError, which an operator reads. A
 * password in a database column is a password in every backup of it.
 */
export function scrubTransportError(message: string): string {
  let out = message;

  const user = process.env.SMTP_USER?.trim();
  const password = process.env.SMTP_PASSWORD?.trim();
  const url = process.env.SMTP_URL?.trim();

  for (const secret of [password, user, url]) {
    if (secret && secret.length >= 4) {
      out = out.split(secret).join("[redacted]");
    }
  }

  // Catches credentials this process does not know, such as the ones
  // inside a URL the operator typed into a different variable.
  out = out.replace(/\b(smtps?):\/\/[^\s@]+@/gi, "$1://[redacted]@");
  out = out.replace(/\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g, "[address]");

  return out.slice(0, 500);
}

function smtpConfig() {
  const url = process.env.SMTP_URL?.trim();
  if (url) return url;

  const host = process.env.SMTP_HOST?.trim();
  if (!host) {
    throw new Error(
      "EMAIL_TRANSPORT=smtp requires SMTP_URL, or SMTP_HOST with " +
        "SMTP_PORT, SMTP_USER and SMTP_PASSWORD.",
    );
  }

  const port = Number(process.env.SMTP_PORT ?? 587);
  const user = process.env.SMTP_USER?.trim();
  const pass = process.env.SMTP_PASSWORD;

  return {
    host,
    port,
    // Implicit TLS on 465; STARTTLS (which nodemailer negotiates) elsewhere.
    secure: process.env.SMTP_SECURE
      ? process.env.SMTP_SECURE === "true"
      : port === 465,
    auth: user ? { user, pass } : undefined,
  };
}

/**
 * The from address.
 *
 * Required rather than defaulted: a guessed From is rejected or spam-filed
 * by every receiver, and the resulting failure is far harder to diagnose
 * than a missing variable at boot.
 */
function fromAddress(): string {
  const from = process.env.EMAIL_FROM?.trim();
  if (!from) {
    throw new Error("EMAIL_TRANSPORT=smtp requires EMAIL_FROM.");
  }
  return from;
}

function createSmtpTransport(): EmailTransport {
  const config = smtpConfig();
  const from = fromAddress();

  // Required lazily so that `nodemailer` is never pulled into a build that
  // does not send mail, and so a malformed config fails at send time with a
  // clear message rather than at import time with a stack trace.
  let mailer: {
    sendMail(options: Record<string, unknown>): Promise<unknown>;
  } | null = null;

  return {
    name: "smtp",
    delivers: true,
    async send(message) {
      if (!mailer) {
        const nodemailer = (await import("nodemailer")).default;
        mailer = nodemailer.createTransport(
          config as Parameters<typeof nodemailer.createTransport>[0],
        );
      }

      try {
        await mailer.sendMail({
          from,
          to: message.to,
          subject: message.subject,
          text: message.text,
          ...(message.html ? { html: message.html } : {}),
        });
      } catch (error) {
        throw new Error(
          scrubTransportError(
            error instanceof Error ? error.message : String(error),
          ),
        );
      }
    },
  };
}

let transport: EmailTransport = consoleTransport;

const configured = process.env.EMAIL_TRANSPORT?.trim().toLowerCase();

if (configured === "smtp") {
  transport = createSmtpTransport();
} else if (configured && configured !== "console") {
  // Fail loudly rather than silently falling back to the console: a
  // deployment that believes it sends password resets but does not is a
  // security problem, not a cosmetic one.
  throw new Error(
    `EMAIL_TRANSPORT="${configured}" is not implemented. ` +
      `Supported values are "console" and "smtp".`,
  );
}

/** True when sending actually delivers. Drives the wording the UI uses. */
export function emailDeliveryConfigured(): boolean {
  return transport.delivers;
}

export function emailTransportName(): string {
  return transport.name;
}

export async function sendEmail(message: OutboundEmail): Promise<void> {
  await transport.send(message);
}

/** Test seam. Not used by application code. */
export function __setTransport(next: EmailTransport) {
  transport = next;
}
