import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/**
 * Listings carry ISO timestamps from their source; the repository converts
 * them to day offsets at the boundary. Formatting therefore takes a number,
 * not a date, and never reads the clock during render — so server and client
 * markup always agree.
 */

/** `5` -> "5 days left", `0` -> "Closes today", `9999` -> "No deadline". */
export function formatDeadline(daysLeft: number): string {
  if (daysLeft >= 9999) return "No deadline";
  if (daysLeft < 0) return "Closed";
  if (daysLeft === 0) return "Closes today";
  if (daysLeft === 1) return "1 day left";
  return `${daysLeft} days left`;
}

/**
 * Deadlines inside a week read as urgent. The 9999 sentinel ("no stated
 * deadline") is deliberately excluded rather than treated as imminent.
 */
export function isUrgent(daysLeft: number): boolean {
  return daysLeft >= 0 && daysLeft <= 7;
}

/** `2` -> "2 days ago". */
export function formatPostedAt(daysAgo: number): string {
  if (daysAgo <= 0) return "today";
  if (daysAgo === 1) return "1 day ago";
  if (daysAgo < 7) return `${daysAgo} days ago`;
  const weeks = Math.round(daysAgo / 7);
  return weeks === 1 ? "1 week ago" : `${weeks} weeks ago`;
}

/** Listings posted in the last three days get a "new" treatment. */
export function isFresh(daysAgo: number): boolean {
  return daysAgo <= 3;
}

/** `6` -> "6h ago", `34` -> "1d ago". */
export function formatHoursAgo(hours: number): string {
  if (hours < 1) return "just now";
  if (hours < 24) return `${Math.round(hours)}h ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? "1d ago" : `${days}d ago`;
}

/**
 * Relative time from an ISO timestamp.
 *
 * Reads the clock, so only call it where data is client-only — the board and
 * the notification list both hydrate from localStorage, whose server snapshot
 * is empty, so nothing reaches this during prerender.
 */
export function formatRelativeFromIso(iso: string): string {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return "unknown";
  return formatHoursAgo(Math.max(0, (Date.now() - ms) / 3_600_000));
}

/** A deadline of 9999 days means the source stated no deadline. */
export const NO_DEADLINE = 9999;

export function hasDeadline(daysLeft: number): boolean {
  return daysLeft < NO_DEADLINE;
}

/** `5600` -> "5.6k". Used for applicant counts. */
export function formatCompact(n: number): string {
  if (n < 1000) return String(n);
  if (n < 100_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${(n / 100_000).toFixed(1)}L`;
}

/** `60000` -> "₹60k". Used by the stipend range slider. */
export function formatInr(n: number): string {
  if (n >= 100_000) return `₹${(n / 100_000).toFixed(n % 100_000 === 0 ? 0 : 1)}L`;
  if (n >= 1000) return `₹${Math.round(n / 1000)}k`;
  return `₹${n}`;
}

/** Stable pseudo-random number from a string, for deterministic demo jitter. */
export function hashToUnit(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return ((h >>> 0) % 10_000) / 10_000;
}

export function pluralize(n: number, one: string, many = `${one}s`): string {
  return n === 1 ? one : many;
}
