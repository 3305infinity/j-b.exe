import "server-only";

/**
 * Telegram delivery. Optional, free, and off unless configured.
 *
 * Telegram is here rather than WhatsApp because a bot costs nothing and
 * needs no business verification: the user creates a bot with @BotFather,
 * puts the token in the environment, and pastes their chat id into
 * settings. WhatsApp would mean a provider account and per-message fees.
 *
 * ## Why this does not use `safeFetch`
 *
 * `safeFetch` exists to stop *user-supplied* URLs reaching internal
 * addresses. The host here is a compile-time constant and the only
 * user-controlled value is the chat id, which is validated as digits in
 * `settings.ts` before it is stored. There is nothing for an attacker to
 * redirect. `safeFetch` is also GET/HEAD only, and a digest body belongs in
 * a POST rather than in a URL that lands in every proxy log in the path.
 *
 * The bot token is a credential and is never logged: `scrub` below removes
 * it from anything this module throws, because the token appears in the
 * request path and therefore in most error messages.
 */

const API_HOST = "https://api.telegram.org";
const TIMEOUT_MS = 10_000;

/** Telegram's hard limit. Longer messages are rejected outright. */
const MAX_MESSAGE_CHARS = 4096;

export function telegramConfigured(): boolean {
  return Boolean(process.env.TELEGRAM_BOT_TOKEN?.trim());
}

function scrub(message: string): string {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) return message;
  return message.split(token).join("[redacted]").replace(/bot\d+:[\w-]+/g, "bot[redacted]");
}

/**
 * Sends one message.
 *
 * Returns false when Telegram is not configured — that is a deployment
 * state, not a delivery failure, and the caller records it as SKIPPED.
 * A genuine transport or API error throws, so it is retried.
 */
export async function sendTelegram(
  chatId: string,
  message: { title: string; body: string; href: string | null },
): Promise<boolean> {
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!token) return false;

  // Re-checked here as well as at the settings boundary. This value ends up
  // in an outbound request body, and one validation site is one chance to
  // be bypassed by a future caller.
  if (!/^-?\d{1,32}$/.test(chatId)) {
    throw new Error("Invalid Telegram chat id.");
  }

  const text = [
    message.title,
    "",
    message.body,
    ...(message.href ? ["", message.href] : []),
  ]
    .join("\n")
    .slice(0, MAX_MESSAGE_CHARS);

  let response: Response;
  try {
    response = await fetch(`${API_HOST}/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        disable_web_page_preview: true,
      }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (error) {
    throw new Error(
      scrub(error instanceof Error ? error.message : String(error)),
    );
  }

  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(
      scrub(`Telegram responded ${response.status}: ${detail.slice(0, 200)}`),
    );
  }

  return true;
}
