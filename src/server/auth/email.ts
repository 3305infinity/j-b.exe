import "server-only";

/**
 * Outbound email.
 *
 * There is no email provider configured, and adding a paid one is out of
 * scope, so this module is honest about what it is: a transport seam with a
 * console implementation behind it.
 *
 * The console transport **prints the verification and reset links to the
 * server log**. That makes the flows genuinely usable in development and
 * fully testable, while never pretending a message reached an inbox. Code
 * that calls `sendEmail` must therefore never tell the user "check your
 * inbox" unless `emailDeliveryConfigured()` is true — see the auth routes,
 * which word their responses around exactly this.
 *
 * To make delivery real, implement `SmtpTransport` (or a provider's SDK) and
 * set EMAIL_TRANSPORT=smtp. Nothing else has to change.
 */

export interface OutboundEmail {
  to: string;
  subject: string;
  /** Plain text. The links must be usable without HTML rendering. */
  text: string;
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

let transport: EmailTransport = consoleTransport;

const configured = process.env.EMAIL_TRANSPORT?.trim().toLowerCase();

if (configured && configured !== "console") {
  // Fail loudly rather than silently falling back to the console: a
  // deployment that believes it sends password resets but does not is a
  // security problem, not a cosmetic one.
  throw new Error(
    `EMAIL_TRANSPORT="${configured}" is not implemented. ` +
      `Only "console" exists in this build. Implement a transport in ` +
      `src/server/auth/email.ts before setting this.`,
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
