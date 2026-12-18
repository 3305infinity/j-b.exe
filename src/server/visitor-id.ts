import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Minting and verifying the anonymous visitor id.
 *
 * Split from `visitor.ts` so it depends on nothing but `node:crypto`.
 * `visitor.ts` reaches the session, which reaches Better Auth and from there
 * the whole app; this half has to be importable from a verification script
 * and from anywhere else that needs to check a signature, without dragging
 * that in.
 *
 * See `visitor.ts` for what a visitor id is *for* and — more importantly —
 * what it deliberately does not authorise.
 */

/** Cookie name. Deliberately not prefixed `auth`: it authenticates nothing. */
export const VISITOR_COOKIE = "jb_vid";

/** A year. Long enough that a returning reader is not recounted daily. */
export const VISITOR_MAX_AGE_SECONDS = 60 * 60 * 24 * 365;

function secret(): string {
  const value = process.env.BETTER_AUTH_SECRET;
  if (!value) {
    /*
     * Refused rather than defaulted. A hardcoded fallback would make every
     * deployment that forgot the variable share a signing key, which is the
     * same as having no signature at all.
     */
    throw new Error(
      "BETTER_AUTH_SECRET is not set; anonymous visitor ids cannot be signed.",
    );
  }
  return value;
}

function sign(value: string): string {
  return createHmac("sha256", secret()).update(value).digest("base64url");
}

/**
 * The id inside a signed cookie value, or null if it was not ours.
 *
 * Compared in constant time. The comparison is not secret-dependent in a way
 * that matters much here, but a signature check written the fast way is the
 * kind of thing that gets copied into somewhere it does matter.
 */
export function decodeVisitorCookie(raw: string | undefined): string | null {
  if (!raw) return null;
  const dot = raw.lastIndexOf(".");
  if (dot <= 0) return null;

  const id = raw.slice(0, dot);
  const given = raw.slice(dot + 1);
  if (!/^[A-Za-z0-9_-]{16,64}$/.test(id)) return null;

  let expected: string;
  try {
    expected = sign(id);
  } catch {
    return null;
  }

  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return null;
  return timingSafeEqual(a, b) ? id : null;
}

/** A fresh, signed cookie value for a brand-new visitor. */
export function newVisitorCookieValue(): { id: string; value: string } {
  const id = randomBytes(16).toString("base64url");
  return { id, value: `${id}.${sign(id)}` };
}

/**
 * HMAC of an identity, so a viewer key is not reversible to an account.
 *
 * Event rows store this rather than a user id, so an operator reading
 * `OpportunityViewEvent` cannot see which person looked at which listing.
 */
export function viewerKeyForUser(userId: string): string {
  return createHmac("sha256", secret()).update(`user:${userId}`).digest("base64url").slice(0, 32);
}

export function viewerKeyForAnon(anonId: string): string {
  return createHmac("sha256", secret()).update(`anon:${anonId}`).digest("base64url").slice(0, 32);
}

/**
 * Does this request look like a crawler rather than a reader?
 *
 * Deliberately conservative and based only on the declared user agent. It is
 * not an anti-abuse system and does not pretend to be one — the real defence
 * against inflation is that a view needs a signed cookie and is unique per
 * viewer per day. This just keeps the obvious, self-identifying automated
 * traffic out of a number people read as "how many humans looked at this".
 */
const BOT_PATTERN =
  /bot|crawler|spider|crawling|slurp|bingpreview|facebookexternalhit|embedly|quora link preview|pinterest|vkshare|whatsapp|flipboard|tumblr|headless|phantomjs|puppeteer|playwright|python-requests|curl\/|wget\/|axios\/|node-fetch|go-http-client|java\/|okhttp|scrapy|lighthouse|gtmetrix|pingdom|uptimerobot/i;

export function looksAutomated(userAgent: string | null | undefined): boolean {
  if (!userAgent || userAgent.trim() === "") {
    // No user agent at all is not a browser. Every mainstream one sends it.
    return true;
  }
  return BOT_PATTERN.test(userAgent);
}
