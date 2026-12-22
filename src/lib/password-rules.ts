/**
 * What makes a password acceptable — stated once.
 *
 * The numbers lived in five places: the Better Auth config, both forms that
 * set a password, and two error strings. Nothing kept them equal, and a
 * form that promises a different rule from the one the server enforces is
 * worse than a form with no guidance: the user satisfies the checklist,
 * presses the button, and is refused anyway.
 *
 * ## There are exactly two rules
 *
 * Length, and an upper bound on length. There is no uppercase requirement,
 * no digit requirement and no symbol requirement, because the server does
 * not enforce any of those — Better Auth checks `minPasswordLength` and
 * `maxPasswordLength` and nothing else. Showing a user a "needs a special
 * character" tick they must satisfy to proceed would be inventing a rule,
 * and composition rules are in any case the part of password policy that
 * NIST SP 800-63B specifically advises against.
 *
 * This module is imported by the server config too, so the two can only
 * drift by somebody editing this file.
 */

/** NIST's floor, and the shortest thing worth calling a password. */
export const PASSWORD_MIN_LENGTH = 8;

/**
 * An upper bound, so a megabyte of text cannot be sent to be hashed.
 * Generous enough that no real passphrase or password manager hits it.
 */
export const PASSWORD_MAX_LENGTH = 128;

export interface PasswordRule {
  id: string;
  /** Shown next to the tick. Phrased as the goal, not as a complaint. */
  label: string;
  test: (password: string) => boolean;
}

/**
 * The checklist, in the order it is shown.
 *
 * Each entry mirrors a check the server actually performs. Adding one here
 * without adding it there would put the form back in the state this module
 * exists to prevent.
 */
export const PASSWORD_RULES: PasswordRule[] = [
  {
    id: "length",
    label: `At least ${PASSWORD_MIN_LENGTH} characters`,
    test: (password) => password.length >= PASSWORD_MIN_LENGTH,
  },
  {
    id: "max",
    label: `No more than ${PASSWORD_MAX_LENGTH} characters`,
    test: (password) => password.length <= PASSWORD_MAX_LENGTH,
  },
];

/** True when every rule the server enforces is satisfied. */
export function passwordIsValid(password: string): boolean {
  return PASSWORD_RULES.every((rule) => rule.test(password));
}

/**
 * The first unmet rule, as a sentence for a field-level error, or `null`.
 *
 * Deliberately returns one message rather than a list: the checklist above
 * already shows every rule and its state, so the error line's job is to
 * name the blocking one on submit.
 */
export function passwordError(password: string): string | null {
  if (password.length < PASSWORD_MIN_LENGTH) {
    return `Use at least ${PASSWORD_MIN_LENGTH} characters.`;
  }
  if (password.length > PASSWORD_MAX_LENGTH) {
    return `That is longer than ${PASSWORD_MAX_LENGTH} characters.`;
  }
  return null;
}
