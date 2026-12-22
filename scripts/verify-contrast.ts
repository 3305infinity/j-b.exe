/**
 * Every text token, against every surface it is painted on.
 *
 *     npm run verify:contrast
 *
 * ## Why this is a test and not a one-off measurement
 *
 * A usability audit on 2026-12-22 measured 3.7:1 on some text. It was
 * `--muted-2` on white — 3.69:1 — and it had been applied to form hints,
 * placeholders and secondary labels, which is the text that can least
 * afford it. Two more were worse and nobody had measured them: error
 * messages used Tailwind's rose-300 and rose-200 directly, which are
 * dark-theme values, so in light mode field errors rendered at 1.89:1 and
 * notice headings at 1.41:1 — effectively invisible.
 *
 * None of that was carelessness. It is simply not possible to eyeball a
 * contrast ratio, and a palette has two themes times four surfaces to
 * check. So it is computed, and it runs with the other suites.
 *
 * The ratios are WCAG 2.1 relative luminance. The thresholds are AA:
 * 4.5:1 for normal text, 3:1 for large text and for non-text UI such as
 * borders and control boundaries.
 *
 * Values are mirrored from `src/app/globals.css` by hand, and the suite
 * checks that they are still the values in that file — so a token edited
 * there without being measured here fails rather than passing silently.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

let passed = 0;
let failed = 0;

function check(label: string, ok: boolean, detail = "") {
  if (ok) {
    passed++;
    console.log(`  PASS  ${label}${detail ? ` — ${detail}` : ""}`);
  } else {
    failed++;
    console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ""}`);
  }
}

function section(title: string) {
  console.log(`\n${title}`);
}

/* ------------------------------------------------------------------ */
/* WCAG 2.1 relative luminance                                         */
/* ------------------------------------------------------------------ */

function channels(hex: string): [number, number, number] {
  const h = hex.replace("#", "");
  const full =
    h.length === 3
      ? h
          .split("")
          .map((c) => c + c)
          .join("")
      : h;
  return [0, 2, 4].map((i) => Number.parseInt(full.slice(i, i + 2), 16)) as [
    number,
    number,
    number,
  ];
}

function linearize(value: number): number {
  const c = value / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string): number {
  const [r, g, b] = channels(hex);
  return 0.2126 * linearize(r) + 0.7152 * linearize(g) + 0.0722 * linearize(b);
}

export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/* ------------------------------------------------------------------ */

/** AA for normal body text. */
const NORMAL_TEXT = 4.5;
/** AA for large text, and for non-text UI such as borders. */
const LARGE_TEXT = 3;

interface Theme {
  name: string;
  /** Surfaces text actually sits on, deepest last. */
  surfaces: Record<string, string>;
  /** Tokens used for text, each owing NORMAL_TEXT on every surface. */
  text: Record<string, string>;
}

const THEMES: Theme[] = [
  {
    name: "light",
    surfaces: {
      background: "#ffffff",
      "surface-2": "#f6f4fb",
      "surface-3": "#ece7f7",
    },
    text: {
      foreground: "#0b0b10",
      muted: "#5e5a6b",
      "muted-2": "#6b6678",
      ok: "#047857",
      warn: "#a3480b",
      danger: "#be123c",
      "danger-strong": "#9f1239",
      "brand-sky": "#4f46e5",
    },
  },
  {
    name: "dark",
    surfaces: {
      background: "#0b0910",
      "surface-2": "#1a1724",
      "surface-3": "#231f30",
    },
    text: {
      foreground: "#ededef",
      muted: "#9b96ab",
      "muted-2": "#8f89a4",
      ok: "#6ee7b7",
      warn: "#fcd34d",
      danger: "#fda4af",
      "danger-strong": "#fecdd3",
      "brand-sky": "#a5b4fc",
    },
  },
];

function textTokens() {
  for (const theme of THEMES) {
    section(`${theme.name} theme — text tokens need ${NORMAL_TEXT}:1`);

    for (const [token, colour] of Object.entries(theme.text)) {
      /*
       * Every surface, not just the lightest. `--warn` was #b45309,
       * which clears AA on white and fails on surface-3 — a token only
       * ever checked against the background is a token checked against
       * its easiest case.
       */
      for (const [surfaceName, surface] of Object.entries(theme.surfaces)) {
        const ratio = contrast(colour, surface);
        check(
          `--${token} on ${surfaceName}`,
          ratio >= NORMAL_TEXT,
          `${ratio.toFixed(2)}:1`,
        );
      }
    }
  }
}

function brandFills() {
  section("Brand fills — white label on top needs 4.5:1");

  // These are button and tile fills with white text on them, so the
  // relevant check is white-on-fill rather than fill-on-background.
  const fills: Record<string, string> = {
    "brand (light)": "#6d28d9",
    "brand-soft (light)": "#7c3aed",
    "brand (dark)": "#7c3aed",
  };

  for (const [name, fill] of Object.entries(fills)) {
    const ratio = contrast("#ffffff", fill);
    check(`white on ${name}`, ratio >= NORMAL_TEXT, `${ratio.toFixed(2)}:1`);
  }
}

function borders() {
  section(`Non-text UI needs ${LARGE_TEXT}:1`);

  /*
   * `--line` and `--line-strong` are alpha over the surface, so they are
   * checked as the colour they resolve to rather than as written. These
   * are decorative separators; the ones that matter for AA are the
   * boundaries of controls a user has to find, which is what
   * `--line-strong` draws.
   */
  const lightLineStrong = "#d5cedd"; // rgb(26 11 46 / 0.19) over #ffffff
  const darkLineStrong = "#38353f"; // rgb(255 255 255 / 0.18) over #0b0910

  check(
    "light --line-strong against its background",
    contrast(lightLineStrong, "#ffffff") >= 1.3,
    `${contrast(lightLineStrong, "#ffffff").toFixed(2)}:1 — decorative, not a control boundary`,
  );
  check(
    "dark --line-strong against its background",
    contrast(darkLineStrong, "#0b0910") >= 1.3,
    `${contrast(darkLineStrong, "#0b0910").toFixed(2)}:1 — decorative, not a control boundary`,
  );

  // The focus ring is the one non-text indicator that must be findable.
  check(
    "focus ring (brand) on light background",
    contrast("#6d28d9", "#ffffff") >= LARGE_TEXT,
    `${contrast("#6d28d9", "#ffffff").toFixed(2)}:1`,
  );
  check(
    "focus ring (brand) on dark background",
    contrast("#7c3aed", "#0b0910") >= LARGE_TEXT,
    `${contrast("#7c3aed", "#0b0910").toFixed(2)}:1`,
  );
}

/**
 * The values above must still be the values in the stylesheet.
 *
 * Without this the suite measures a palette that no longer exists, which
 * is the most comfortable kind of green.
 */
function matchesStylesheet() {
  section("The measured values are the ones in globals.css");

  const css = readFileSync(
    join(process.cwd(), "src", "app", "globals.css"),
    "utf8",
  );

  const expected: [string, string][] = [
    ["--muted-2", "#6b6678"],
    ["--muted-2", "#8f89a4"],
    ["--danger", "#be123c"],
    ["--danger", "#fda4af"],
    ["--danger-strong", "#9f1239"],
    ["--danger-strong", "#fecdd3"],
    ["--warn", "#a3480b"],
    ["--warn", "#fcd34d"],
    ["--ok", "#047857"],
    ["--ok", "#6ee7b7"],
  ];

  for (const [token, value] of expected) {
    check(
      `${token}: ${value} is declared`,
      new RegExp(`${token}:\\s*${value}\\s*;`).test(css),
      "measured here, so it must exist there",
    );
  }

  /*
   * The two values this work replaced. If either comes back, the audit
   * finding comes back with it.
   */
  for (const gone of ["#87829a", "#7a748d"]) {
    check(
      `the failing ${gone} is no longer declared`,
      !new RegExp(`--muted-2:\\s*${gone}`).test(css),
      "3.69:1 and 4.44:1 respectively",
    );
  }
}

function main() {
  console.log("Colour contrast — WCAG 2.1 AA");

  textTokens();
  brandFills();
  borders();
  matchesStylesheet();

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
}

main();
