/**
 * Overlays must not be able to take the page hostage.
 *
 *     npm run verify:overlays
 *
 * ## What this can and cannot prove
 *
 * It reads source, not a browser. It cannot tap a backdrop, so it does
 * not prove that outside-click closes a menu — it proves the menu is
 * built on the primitive that implements outside-click, Escape, focus
 * trapping and a scroll lock that is released, rather than on a hand
 * rolled panel that implemented none of them. That distinction is the
 * entire bug it was written for, so it is worth asserting even though it
 * is structural.
 *
 * The bug: the landing header's mobile menu was a bare `div` rendered
 * inside a `position: fixed` header, with `document.body.style.overflow`
 * set by hand. Nothing closed it except its own toggle, and the scroll
 * lock stayed on while it was open — so a mobile tester found the page
 * under it unscrollable and largely untappable, and had no way to
 * recover. The fix was to stop hand-rolling it.
 *
 * Browser-level behaviour — open, outside click, Escape, internal
 * navigation, route change, reopen, focus restoration — lives in
 * `scripts/verify-browser.mjs`, which drives a real Chromium. The two
 * are complementary: this one fails if someone reintroduces a hand-rolled
 * lock in source, that one fails if the primitive stops behaving.
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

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

const ROOT = process.cwd();
const SRC = join(ROOT, "src");

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) sourceFiles(full, out);
    else if (/\.tsx?$/.test(entry)) out.push(full);
  }
  return out;
}

function read(path: string): string {
  return readFileSync(join(ROOT, path), "utf8");
}

/* ------------------------------------------------------------------ */

function noHandRolledLocks() {
  section("Nothing takes the page hostage by hand");

  const files = sourceFiles(SRC);

  /*
   * `pointer-events: none` on the body is the style that makes a page
   * look completely normal and answer nothing. Radix sets it while a
   * modal is genuinely open and removes it on close; anything else
   * writing it is a lock with no owner.
   */
  const pointerEventWriters = files.filter((file) => {
    const text = readFileSync(file, "utf8");
    return /document\.body\.style\.pointerEvents\s*=/.test(text);
  });
  check(
    "no component assigns document.body.style.pointerEvents",
    pointerEventWriters.length === 0,
    pointerEventWriters.map((f) => relative(ROOT, f)).join(", ") || "none",
  );

  const overflowWriters = files.filter((file) => {
    const text = readFileSync(file, "utf8");
    return /document\.body\.style\.overflow\s*=/.test(text);
  });
  check(
    "no component assigns document.body.style.overflow",
    overflowWriters.length === 0,
    overflowWriters.map((f) => relative(ROOT, f)).join(", ") ||
      "scroll locking belongs to the dialog primitive",
  );
}

function landingMenu() {
  section("The landing header's mobile menu");

  const header = read("src/components/landing/site-header.tsx");

  check(
    "it is built on the shared sheet primitive",
    /SheetContent/.test(header) && /from "@\/components\/ui\/dialog"/.test(header),
    "outside-click, Escape and focus handling come from Radix",
  );
  check(
    "it is not a hand-rolled conditional panel",
    !/\{menuOpen && \(\s*<div/.test(header),
  );
  check(
    "it no longer locks body scroll by hand",
    !/document\.body\.style/.test(header),
  );
  check(
    "it closes on a route change",
    /usePathname/.test(header) && /setMenuOpen\(false\)/.test(header),
  );
  check(
    "it has an accessible name",
    /DialogTitle/.test(header),
    "a dialog without one is announced as an unlabelled group",
  );
  check(
    "the trigger declares what it opens",
    /aria-haspopup="dialog"/.test(header) && /aria-expanded=\{menuOpen\}/.test(header),
  );

  // Every link in the sheet closes it before navigating.
  const sheetBody = header.slice(header.indexOf("<SheetContent"));
  const links = sheetBody.match(/<Link\b/g)?.length ?? 0;
  const closers = sheetBody.match(/setMenuOpen\(false\)/g)?.length ?? 0;
  check(
    "every link in the sheet closes it on the way out",
    links > 0 && closers >= links,
    `${links} link(s), ${closers} close handler(s)`,
  );
}

function guard() {
  section("The safety net");

  const path = "src/components/providers/overlay-guard.tsx";
  const source = read(path);

  check(
    "it is mounted at the root",
    /OverlayGuard/.test(read("src/components/providers/app-providers.tsx")),
  );
  check(
    "it runs on every route change",
    /usePathname/.test(source) && /\[pathname\]/.test(source),
  );
  check(
    "it checks the DOM before touching anything",
    /querySelector\(OPEN_OVERLAY\)/.test(source),
    "a lock belonging to an open overlay is left alone",
  );
  check(
    "it only ever removes styles, never sets them",
    // `=[^=]` so the guard's own `=== "none"` reads are not mistaken
    // for writes.
    /removeProperty/.test(source) &&
      !/body\.style\.(pointerEvents|overflow)\s*=[^=]/.test(source),
    "it cannot itself become the thing that disables the page",
  );
  check(
    "it renders nothing",
    /return null;/.test(source),
  );
}

function dialogsAreLabelled() {
  section("Every dialog has an accessible name");

  const files = sourceFiles(SRC).filter((file) => {
    const text = readFileSync(file, "utf8");
    return /<(SheetContent|DialogContent)\b/.test(text);
  });

  for (const file of files) {
    const text = readFileSync(file, "utf8");
    const name = relative(ROOT, file).replace(/\\/g, "/");
    check(
      `${name} labels its dialog`,
      /DialogTitle/.test(text),
      "screen readers announce the title on open",
    );
  }

  check("at least one dialog was inspected", files.length > 0, `${files.length} file(s)`);
}

function main() {
  console.log("Overlay dismissal and page-lock safety (structural)");

  noHandRolledLocks();
  landingMenu();
  guard();
  dialogsAreLabelled();

  console.log(`\n${passed} passed, ${failed} failed`);
  console.log(
    "\nBehaviour in a real browser — tap, outside-click, Escape, focus\n" +
      "movement, route changes — is covered by `npm run verify:browser`,\n" +
      "which drives Chromium over CDP and dispatches taps at real\n" +
      "coordinates. Run both: this suite catches a hand-rolled lock\n" +
      "reappearing in source, that one catches it misbehaving.",
  );
  if (failed > 0) process.exitCode = 1;
}

main();
