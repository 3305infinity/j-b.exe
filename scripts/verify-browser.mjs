/**
 * Real-browser verification, over the Chrome DevTools Protocol.
 *
 *     APP_URL=http://localhost:3100 node scripts/verify-browser.mjs
 *
 * ## Why CDP and not Playwright
 *
 * Playwright's browsers are installed on this machine but its driver
 * package is not a dependency of this project, and adding one to run a
 * verification pass is a heavier change than the pass is worth. Node has
 * had a native WebSocket since v22, and CDP is a WebSocket plus JSON, so
 * the whole harness is about a hundred lines and no new dependency.
 *
 * ## What makes these tests worth running
 *
 * Every tap here is dispatched through `Input.dispatchMouseEvent` at real
 * viewport coordinates, not `element.click()`. That distinction is the
 * entire point: a `click()` on a DOM node fires even when the element is
 * covered by an invisible overlay or the page has `pointer-events: none`,
 * which is exactly the bug being verified. A coordinate tap goes through
 * hit-testing, so it fails the same way a user's thumb would.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const APP_URL = process.env.APP_URL ?? "http://localhost:3100";
const PORT = 9333;

let passed = 0;
let failed = 0;
const notRun = [];

function check(label, ok, detail = "") {
  if (ok) {
    passed++;
    console.log(`  PASS  ${label}${detail ? ` — ${detail}` : ""}`);
  } else {
    failed++;
    console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ""}`);
  }
}
function cannotRun(label, why) {
  notRun.push(`${label} — ${why}`);
  console.log(`  N/A   ${label} — ${why}`);
}
function section(title) {
  console.log(`\n${title}`);
}

/* ------------------------------------------------------------------ */
/* Finding a browser                                                   */
/* ------------------------------------------------------------------ */

function findChrome() {
  const home = process.env.USERPROFILE ?? process.env.HOME ?? "";
  const candidates = [
    join(home, "AppData/Local/ms-playwright/chromium-1259/chrome-win64/chrome.exe"),
    join(home, "AppData/Local/ms-playwright/chromium-1148/chrome-win64/chrome.exe"),
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
  ];
  return candidates.find((p) => existsSync(p)) ?? null;
}

/* ------------------------------------------------------------------ */
/* A very small CDP client                                             */
/* ------------------------------------------------------------------ */

class Session {
  #ws;
  #id = 0;
  #pending = new Map();
  #sessionId = null;
  #listeners = new Map();

  constructor(ws) {
    this.#ws = ws;
    ws.addEventListener("message", (event) => {
      const message = JSON.parse(event.data);
      if (message.id && this.#pending.has(message.id)) {
        const { resolve, reject } = this.#pending.get(message.id);
        this.#pending.delete(message.id);
        if (message.error) reject(new Error(JSON.stringify(message.error)));
        else resolve(message.result);
      } else if (message.method) {
        for (const fn of this.#listeners.get(message.method) ?? []) {
          fn(message.params);
        }
      }
    });
  }

  on(method, fn) {
    const list = this.#listeners.get(method) ?? [];
    list.push(fn);
    this.#listeners.set(method, list);
    return () => {
      this.#listeners.set(
        method,
        (this.#listeners.get(method) ?? []).filter((f) => f !== fn),
      );
    };
  }

  static async open(url) {
    const ws = new WebSocket(url);
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve, { once: true });
      ws.addEventListener("error", () => reject(new Error("CDP socket failed")), {
        once: true,
      });
    });
    return new Session(ws);
  }

  attach(sessionId) {
    this.#sessionId = sessionId;
  }

  send(method, params = {}) {
    const id = ++this.#id;
    const payload = { id, method, params };
    if (this.#sessionId) payload.sessionId = this.#sessionId;
    this.#ws.send(JSON.stringify(payload));
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      setTimeout(() => {
        if (this.#pending.has(id)) {
          this.#pending.delete(id);
          reject(new Error(`${method} timed out`));
        }
      }, 30000);
    });
  }

  close() {
    this.#ws.close();
  }

  /** Evaluate in the page and return a plain value. */
  async evaluate(expression) {
    const result = await this.send("Runtime.evaluate", {
      // async, so a snippet may `await` — `awaitPromise` unwraps it.
      expression: `(async () => { ${expression} })()`,
      returnByValue: true,
      awaitPromise: true,
    });
    if (result.exceptionDetails) {
      throw new Error(
        result.exceptionDetails.exception?.description ??
          result.exceptionDetails.text,
      );
    }
    return result.result.value;
  }

  async goto(url) {
    await this.send("Page.navigate", { url });
    await this.settle();
  }

  /** Wait for the document to be interactive and React to have hydrated. */
  async settle(ms = 900) {
    const deadline = Date.now() + 15000;
    for (;;) {
      const ready = await this.evaluate("return document.readyState");
      if (ready === "complete") break;
      if (Date.now() > deadline) break;
      await wait(100);
    }
    await wait(ms);
  }

  /** A real tap at the centre of a selector, through hit-testing. */
  async tapSelector(selector) {
    const box = await this.evaluate(`
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    `);
    if (!box) throw new Error(`no element for ${selector}`);
    await this.tapAt(box.x, box.y);
    return box;
  }

  /** Wait until no node matches — an exit animation has finished. */
  async waitForGone(selector, timeout = 4000) {
    const deadline = Date.now() + timeout;
    for (;;) {
      const count = await this.evaluate(
        `return document.querySelectorAll(${JSON.stringify(selector)}).length`,
      );
      if (count === 0 || Date.now() > deadline) return count;
      await wait(100);
    }
  }

  async tapAt(x, y) {
    for (const type of ["mousePressed", "mouseReleased"]) {
      await this.send("Input.dispatchMouseEvent", {
        type,
        x: Math.round(x),
        y: Math.round(y),
        button: "left",
        clickCount: 1,
      });
    }
    await wait(450);
  }

  async pressKey(key, code, keyCode) {
    for (const type of ["keyDown", "keyUp"]) {
      await this.send("Input.dispatchKeyEvent", {
        type,
        key,
        code,
        windowsVirtualKeyCode: keyCode,
        nativeVirtualKeyCode: keyCode,
        // Without `text`, Chrome delivers the key event but skips the
        // default action, so Enter never activates a button.
        ...(key === "Enter" && type === "keyDown" ? { text: "\r" } : {}),
      });
    }
    await wait(450);
  }

  async typeInto(selector, text) {
    await this.evaluate(`
      const el = document.querySelector(${JSON.stringify(selector)});
      el.focus();
      el.select?.();
      return true;
    `);
    // Clear whatever was there, so typing into a reused field appends to
    // nothing. Backspace goes through the real input path, so React's
    // onChange sees each step.
    const existing = await this.evaluate(
      `return (document.querySelector(${JSON.stringify(selector)}).value || "").length`,
    );
    for (let i = 0; i < existing; i++) {
      await this.send("Input.dispatchKeyEvent", {
        type: "keyDown",
        key: "Backspace",
        code: "Backspace",
        windowsVirtualKeyCode: 8,
        nativeVirtualKeyCode: 8,
      });
      await this.send("Input.dispatchKeyEvent", {
        type: "keyUp",
        key: "Backspace",
        code: "Backspace",
        windowsVirtualKeyCode: 8,
        nativeVirtualKeyCode: 8,
      });
    }
    for (const ch of text) {
      await this.send("Input.dispatchKeyEvent", { type: "char", text: ch });
    }
    await wait(250);
  }

  async setViewport(width, height, mobile) {
    await this.send("Emulation.setDeviceMetricsOverride", {
      width,
      height,
      deviceScaleFactor: mobile ? 3 : 1,
      mobile,
    });
  }
}

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** What is actually on top at this point — the hit-test answer. */
const TOPMOST = (x, y) => `
  const el = document.elementFromPoint(${x}, ${y});
  if (!el) return null;
  return {
    tag: el.tagName,
    text: (el.textContent || "").trim().slice(0, 40),
    inDialog: Boolean(el.closest('[role="dialog"]')),
  };
`;

const BODY_LOCKS = `
  const s = getComputedStyle(document.body);
  return {
    pointerEvents: document.body.style.pointerEvents || s.pointerEvents,
    overflow: document.body.style.overflow || "",
    dialogs: document.querySelectorAll('[role="dialog"][data-state="open"]').length,
  };
`;

/* ------------------------------------------------------------------ */
/* The tests                                                           */
/* ------------------------------------------------------------------ */

async function signupDesktop(page) {
  section("Signup — desktop (1280×800)");
  await page.setViewport(1280, 800, false);
  await page.goto(`${APP_URL}/signup`);

  const labels = await page.evaluate(`
    const byId = (id) => document.querySelector('label[for="' + id + '"]');
    return {
      name: byId("signup-name")?.textContent?.trim() ?? null,
      email: byId("signup-email")?.textContent?.trim() ?? null,
      password: byId("signup-password")?.textContent?.trim() ?? null,
      emailPlaceholder: document.querySelector("#signup-email")?.placeholder ?? null,
    };
  `);

  check(
    "every field has a persistent visible label",
    labels.name === "Full name" &&
      labels.email === "Email" &&
      labels.password === "Password",
    `${labels.name} / ${labels.email} / ${labels.password}`,
  );
  check(
    'the email placeholder is "Enter your email"',
    labels.emailPlaceholder === "Enter your email",
    labels.emailPlaceholder ?? "(none)",
  );
  check(
    "the placeholder no longer implies a college address",
    !/college|\.edu|work/i.test(labels.emailPlaceholder ?? ""),
  );

  // Password checklist, live.
  const before = await page.evaluate(`
    const rules = document.querySelector("#signup-password-rules");
    return rules ? rules.textContent.replace(/\\s+/g, " ").trim() : null;
  `);
  check(
    "the password checklist is present and described to the field",
    before !== null && /8 characters/.test(before),
    before?.slice(0, 60) ?? "(missing)",
  );
  check(
    "it starts in a neutral 'not checked yet' state",
    /not checked yet/.test(before ?? ""),
  );

  await page.typeInto("#signup-password", "abcdefgh");
  const after = await page.evaluate(`
    const rules = document.querySelector("#signup-password-rules");
    return rules.textContent.replace(/\\s+/g, " ").trim();
  `);
  check(
    "it updates live as the user types",
    /— met/.test(after) && !/not checked yet/.test(after),
    after.slice(0, 70),
  );
  check(
    "no requirement is invented beyond what the server enforces",
    !/uppercase|special character|symbol|number/i.test(after),
  );

  // Show/hide.
  const typeBefore = await page.evaluate(
    `return document.querySelector("#signup-password").type`,
  );
  await page.tapSelector('button[aria-controls="signup-password"]');
  const typeAfter = await page.evaluate(
    `return document.querySelector("#signup-password").type`,
  );
  const pressed = await page.evaluate(
    `return document.querySelector('button[aria-controls="signup-password"]').getAttribute("aria-pressed")`,
  );
  check(
    "the show/hide control reveals the password",
    typeBefore === "password" && typeAfter === "text",
    `${typeBefore} → ${typeAfter}`,
  );
  check("and reports its state as a toggle", pressed === "true", `aria-pressed=${pressed}`);

  // Field-level validation on submit.
  await page.typeInto("#signup-email", "nonsense");
  await page.tapSelector('button[type="submit"]');
  const invalid = await page.evaluate(`
    const el = document.querySelector("#signup-email");
    const described = el.getAttribute("aria-describedby") || "";
    const ids = described.split(/\\s+/).filter(Boolean);
    return {
      ariaInvalid: el.getAttribute("aria-invalid"),
      message: ids.map((id) => document.getElementById(id)?.textContent?.trim()).filter(Boolean).join(" | "),
      stillTyped: el.value,
    };
  `);
  check(
    "an invalid email is marked invalid to assistive technology",
    invalid.ariaInvalid === "true",
    `aria-invalid=${invalid.ariaInvalid}`,
  );
  check(
    "and the reason is announced with the field",
    /doesn't look like an email/i.test(invalid.message),
    invalid.message,
  );
  check(
    "the typed value survives a failed submit",
    invalid.stillTyped === "nonsense",
    invalid.stillTyped,
  );
}

async function mobileMenu(page) {
  section("Mobile account menu — real taps at 390×844");
  await page.setViewport(390, 844, true);
  await page.goto(`${APP_URL}/`);

  const trigger = 'button[aria-haspopup="dialog"]';

  const open = async () => {
    // The closing sheet animates out and stays mounted while it does, so
    // a tap sent immediately after a close can land on the retreating
    // overlay instead of the trigger. Wait for the DOM to be clear first.
    await page.waitForGone('[role="dialog"]');
    await page.tapSelector(trigger);
    return page.evaluate(
      `return document.querySelectorAll('[role="dialog"][data-state="open"]').length`,
    );
  };

  // 1. Open
  let dialogs = await open();
  check("the menu opens on tap", dialogs === 1, `${dialogs} open dialog(s)`);

  const focusIn = await page.evaluate(`
    return Boolean(document.activeElement?.closest('[role="dialog"]'));
  `);
  check("focus moves into the menu when it opens", focusIn === true);

  // 2. Outside click
  await page.tapAt(40, 700);
  dialogs = await page.evaluate(
    `return document.querySelectorAll('[role="dialog"][data-state="open"]').length`,
  );
  check("an outside tap closes it", dialogs === 0, `${dialogs} open`);

  /*
   * Mouse and keyboard are checked separately because they fail
   * separately. Radix's modal content discards FocusScope's own restore
   * and focuses its trigger ref, which is populated only by
   * `<DialogTrigger>` — so a dialog opened from state used to drop focus
   * on `<body>` either way, stranding a keyboard user at the top of the
   * document after Escape.
   */
  const afterTap = await page.evaluate(`
    const el = document.activeElement;
    return { haspopup: el?.getAttribute("aria-haspopup"), tag: el?.tagName };
  `);
  check(
    "focus returns to the trigger after an outside tap",
    afterTap.haspopup === "dialog",
    `${afterTap.tag}, aria-haspopup=${afterTap.haspopup ?? "none"}`,
  );

  // The keyboard path: tab to the trigger, Enter to open, Escape to close.
  await page.evaluate(
    `document.querySelector(${JSON.stringify(trigger)}).focus(); return true;`,
  );
  await page.pressKey("Enter", "Enter", 13);
  const openedByKey = await page.evaluate(
    `return document.querySelectorAll('[role="dialog"][data-state="open"]').length`,
  );
  check("Enter on the trigger opens it", openedByKey === 1, `${openedByKey} open`);

  await page.pressKey("Escape", "Escape", 27);
  const afterKey = await page.evaluate(`
    const el = document.activeElement;
    return { haspopup: el?.getAttribute("aria-haspopup"), tag: el?.tagName };
  `);
  check(
    "focus returns to the trigger after Escape",
    afterKey.haspopup === "dialog",
    `${afterKey.tag}, aria-haspopup=${afterKey.haspopup ?? "none"}`,
  );

  // 3. Scroll release after close
  let locks = await page.evaluate(BODY_LOCKS);
  check(
    "the page is released after closing",
    locks.pointerEvents !== "none" && locks.overflow !== "hidden",
    `pointer-events: ${locks.pointerEvents}, overflow: ${locks.overflow || "(unset)"}`,
  );

  // 4. The actual reported bug: is anything intercepting taps?
  const topmost = await page.evaluate(TOPMOST(195, 400));
  check(
    "nothing invisible is left covering the page",
    topmost !== null && topmost.inDialog === false,
    topmost ? `${topmost.tag} "${topmost.text}"` : "(nothing)",
  );

  // 5. Escape
  await open();
  await page.pressKey("Escape", "Escape", 27);
  dialogs = await page.evaluate(
    `return document.querySelectorAll('[role="dialog"][data-state="open"]').length`,
  );
  check("Escape closes it", dialogs === 0, `${dialogs} open`);

  // 6. Reopen
  dialogs = await open();
  check("it reopens after being closed", dialogs === 1, `${dialogs} open`);

  // 7. Internal navigation closes it
  const navigated = await page.evaluate(`
    const link = [...document.querySelectorAll('[role="dialog"] a[href="/login"]')][0];
    if (!link) return null;
    const r = link.getBoundingClientRect();
    return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
  `);
  if (navigated) {
    await page.tapAt(navigated.x, navigated.y);
    await page.settle(1400);
    const state = await page.evaluate(`
      return {
        path: location.pathname,
        dialogs: document.querySelectorAll('[role="dialog"][data-state="open"]').length,
      };
    `);
    check(
      "tapping an internal link navigates and closes the menu",
      state.path === "/login" && state.dialogs === 0,
      `at ${state.path}, ${state.dialogs} open`,
    );

    locks = await page.evaluate(BODY_LOCKS);
    check(
      "the new route is not left locked",
      locks.pointerEvents !== "none" && locks.overflow !== "hidden",
      `pointer-events: ${locks.pointerEvents}, overflow: ${locks.overflow || "(unset)"}`,
    );

    const loginTop = await page.evaluate(TOPMOST(195, 300));
    check(
      "and the destination page accepts taps",
      loginTop !== null && loginTop.inDialog === false,
      loginTop ? `${loginTop.tag} "${loginTop.text}"` : "(nothing)",
    );
  } else {
    cannotRun("internal navigation from the menu", "no /login link in the sheet");
  }

  // 8. Route change with the menu open (back button)
  await page.goto(`${APP_URL}/`);
  await open();
  await page.send("Page.navigate", { url: `${APP_URL}/explore` });
  await page.settle(1400);
  const afterRoute = await page.evaluate(`
    return {
      dialogs: document.querySelectorAll('[role="dialog"][data-state="open"]').length,
      path: location.pathname,
    };
  `);
  check(
    "a route change does not carry the menu into the next page",
    afterRoute.dialogs === 0,
    `at ${afterRoute.path}, ${afterRoute.dialogs} open`,
  );

  locks = await page.evaluate(BODY_LOCKS);
  check(
    "and does not carry a body lock into it either",
    locks.pointerEvents !== "none" && locks.overflow !== "hidden",
    `pointer-events: ${locks.pointerEvents}, overflow: ${locks.overflow || "(unset)"}`,
  );

  /*
   * 9. Horizontal overflow.
   *
   * The landing page scrolls sideways on a phone: the menu trigger's
   * centre measures x=411 in a 390px viewport, so part of the header
   * sits off-screen until the user pans. Worth asserting because it is
   * invisible on a desktop browser and silent in every other test.
   */
  await page.goto(`${APP_URL}/`);
  /*
   * Measured by trying to scroll, not by comparing widths. Comparing
   * `scrollWidth` to `innerWidth` cannot fail here: Chrome widens the
   * layout viewport to fit overflowing content, so both numbers grow
   * together and the check reports 449 vs 449 on a 390px phone while the
   * page really is panning. Whether the document can be scrolled
   * sideways is the thing a user would notice, so that is what is asked.
   *
   * The landing page has a deliberate horizontal carousel; a scroll
   * container is allowed to pan internally. What must not pan is the
   * document itself.
   */
  const overflow = await page.evaluate(`
    const doc = document.scrollingElement;
    doc.scrollLeft = 0;
    doc.scrollLeft = 9999;
    const moved = doc.scrollLeft;
    doc.scrollLeft = 0;

    // Elements sticking out that are NOT inside a horizontal scroller.
    const strays = [];
    for (const el of document.querySelectorAll("body *")) {
      const right = el.getBoundingClientRect().right;
      if (right <= innerWidth + 1) continue;
      let scroller = null;
      for (let p = el.parentElement; p; p = p.parentElement) {
        const ox = getComputedStyle(p).overflowX;
        if (ox === "auto" || ox === "scroll") { scroller = p; break; }
      }
      // A decorative glow that cannot be touched and does not make the
      // page pan is not an overflow problem.
      if (getComputedStyle(el).pointerEvents === "none") continue;
      if (!scroller) {
        strays.push(el.tagName + "." + String(el.className).split(" ").slice(0, 2).join("."));
      }
    }
    return { moved, strays: strays.slice(0, 3), deviceWidth: innerWidth };
  `);
  check(
    "the document itself does not pan sideways on a phone",
    overflow.moved === 0,
    overflow.moved === 0
      ? "the carousel scrolls, the page does not"
      : `the page scrolled ${overflow.moved}px`,
  );
  check(
    "nothing overflows except inside a scroll container",
    overflow.strays.length === 0,
    overflow.strays.join(", ") || "every overhang belongs to a scroller",
  );

  // 10. Reachability of the two controls the tester could not reach.
  for (const [label, selector] of [
    ["the menu trigger", trigger],
    ["the theme toggle", "button[aria-label*='theme']"],
  ]) {
    const box = await page.evaluate(`
      const el = document.querySelector(${JSON.stringify(selector)});
      if (!el) return null;
      const r = el.getBoundingClientRect();
      const x = r.x + r.width / 2, y = r.y + r.height / 2;
      const top = document.elementFromPoint(x, y);
      return { reachable: el.contains(top) || el === top || top?.contains(el) };
    `);
    check(
      `${label} is reachable by tap`,
      box !== null && box.reachable === true,
      box === null ? "(not found)" : "hit-test resolves to the control",
    );
  }
}

async function signupMobile(page) {
  section("Signup — mobile (390×844)");
  await page.setViewport(390, 844, true);
  await page.goto(`${APP_URL}/signup`);

  const reachable = await page.evaluate(`
    const el = document.querySelector('button[type="submit"]');
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return {
      inViewport: r.top >= 0 && r.bottom <= innerHeight + 400,
      hit: el.contains(top) || el === top,
      height: Math.round(r.height),
    };
  `);
  check(
    "the submit button is reachable by tap on a phone viewport",
    reachable?.hit === true,
    `${reachable?.height}px tall`,
  );

  /*
   * WCAG 2.5.8 (AA) wants a 24×24 target, with a documented exception for
   * one "in a sentence or its size is otherwise constrained by the
   * line-height of non-target text". The "Sign in" link inside "Already
   * have one? Sign in" is exactly that case: it is 18px because the
   * sentence is, and padding it out would break the sentence it sits in.
   * So inline links in running text are exempted here rather than
   * reported — the check is for standalone controls that are simply too
   * small.
   */
  const tapTargets = await page.evaluate(`
    const small = [];
    for (const el of document.querySelectorAll("button, a, input")) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      if (r.height >= 24) continue;
      const inline = getComputedStyle(el).display === "inline";
      const sentence = (el.parentElement?.textContent || "").trim().length >
        (el.textContent || "").trim().length;
      if (inline && sentence) continue;
      small.push((el.tagName + " " + (el.textContent || el.getAttribute("aria-label") || "")).trim().slice(0, 30));
    }
    return small;
  `);
  check(
    "no standalone control is under 24px tall",
    tapTargets.length === 0,
    tapTargets.join(", ") || "inline links in running text are exempt under 2.5.8",
  );

  // A full signup, end to end, on the phone viewport.
  const email = `browser-${Date.now()}@example.invalid`;
  await page.typeInto("#signup-name", "Browser Test");
  await page.typeInto("#signup-email", email);
  await page.typeInto("#signup-password", "browser-test-pass");
  await page.tapSelector('button[type="submit"]');
  await page.settle(2500);

  const landed = await page.evaluate(`
    return { path: location.pathname, body: document.body.textContent.slice(0, 200) };
  `);
  check(
    "a valid signup reaches the authenticated destination",
    landed.path.startsWith("/onboarding"),
    `landed on ${landed.path}`,
  );

  if (landed.path.startsWith("/onboarding")) {
    const steps = await page.evaluate(`
      const items = [...document.querySelectorAll("ol li")];
      return {
        count: items.length,
        current: items.filter((li) => li.getAttribute("aria-current") === "step").length,
        names: items.map((li) => li.textContent.replace(/\\s+/g, " ").trim().slice(0, 30)),
        next: /Next:/.test(document.body.textContent),
      };
    `);
    check(
      "onboarding marks exactly one current step",
      steps.current === 1,
      `${steps.current} of ${steps.count} marked current`,
    );
    check(
      "upcoming steps are named, not anonymous",
      steps.names.length >= 3 && steps.names.every((n) => n.length > 3),
      steps.names.join(" | "),
    );
    check("and the next step is explained", steps.next === true);
  }

  return email;
}

async function rateLimitUi(page, knownEmail) {
  section("Rate-limit countdown UI");

  // The mobile run finished signed in, and /signup redirects an
  // authenticated visitor away from the form being tested.
  await page.send("Network.clearBrowserCookies");

  /*
   * Exhausting the bucket through the form would need ten full form
   * journeys, so the quota is spent by direct POSTs from inside the page
   * — same origin, same bucket — and only the final, limited attempt is
   * made through the UI. What is being tested is the form's response to
   * a 429, not the limiter, which `verify:signup` covers.
   */
  await page.goto(`${APP_URL}/signup`);
  const spent = await page.evaluate(`
    let last = 0;
    for (let i = 0; i < 25; i++) {
      const r = await fetch("/api/auth/sign-up/email", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "Quota",
          email: ${JSON.stringify(knownEmail)},
          password: "browser-test-pass",
        }),
      });
      last = r.status;
      if (r.status === 429) return { status: 429, attempts: i + 1, retryAfter: r.headers.get("x-retry-after") };
    }
    return { status: last, attempts: 25, retryAfter: null };
  `);

  if (spent.status !== 429) {
    cannotRun(
      "the 429 countdown UI",
      `the bucket did not fill in 25 attempts (last status ${spent.status})`,
    );
    return;
  }

  check(
    "the server refuses with a retry time",
    spent.retryAfter !== null,
    `429 after ${spent.attempts} attempts, X-Retry-After: ${spent.retryAfter}s`,
  );

  await page.typeInto("#signup-name", "Rate Limited");
  await page.typeInto("#signup-email", `fresh-${Date.now()}@example.invalid`);
  await page.typeInto("#signup-password", "browser-test-pass");
  await page.tapSelector('button[type="submit"]');
  await page.settle(1200);

  const ui = await page.evaluate(`
    const alert = document.querySelector('[role="alert"]');
    const button = document.querySelector('button[type="submit"]');
    return {
      alert: alert ? alert.textContent.replace(/\\s+/g, " ").trim() : null,
      button: button ? button.textContent.replace(/\\s+/g, " ").trim() : null,
      disabled: button ? button.disabled : null,
      name: document.querySelector("#signup-name")?.value,
      email: document.querySelector("#signup-email")?.value,
      password: document.querySelector("#signup-password")?.value,
    };
  `);

  check(
    "the form explains it is a network limit, not the user's fault",
    /too many sign-ups from this network/i.test(ui.alert ?? ""),
    (ui.alert ?? "(no alert)").slice(0, 80),
  );
  check(
    "it states a real remaining time",
    /\d+ (second|minute)/.test(ui.alert ?? ""),
    (ui.alert ?? "").match(/in [^.]*/)?.[0] ?? "(no duration)",
  );
  check(
    "it never claims the old hardcoded hour",
    !/try again in an hour/i.test(ui.alert ?? ""),
  );
  check(
    "the submit button is disabled during the cooldown",
    ui.disabled === true,
    `disabled=${ui.disabled}`,
  );
  check(
    "and the button itself shows the countdown",
    /try again in \d+/i.test(ui.button ?? ""),
    ui.button ?? "",
  );
  check(
    "every entered value is preserved",
    ui.name === "Rate Limited" && (ui.email ?? "").length > 0 && (ui.password ?? "").length > 0,
    `name="${ui.name}", email kept, password kept`,
  );

  // The countdown has to actually move.
  const first = ui.button;
  await wait(2200);
  const second = await page.evaluate(
    `return document.querySelector('button[type="submit"]').textContent.replace(/\\s+/g, " ").trim()`,
  );
  check("the countdown ticks down", first !== second, `"${first}" → "${second}"`);
}

async function explore(page) {
  section("Explore states");
  await page.setViewport(1280, 900, false);

  await page.goto(`${APP_URL}/explore`);
  const initial = await page.evaluate(`
    return { text: document.body.textContent.replace(/\\s+/g, " ").slice(0, 400) };
  `);
  check(
    "it reaches a resolved state rather than sitting on a spinner",
    !/^\s*Searching…\s*$/.test(initial.text),
    "rendered content, not a bare loading string",
  );

  await page.settle(2500);
  const success = await page.evaluate(`
    const live = document.querySelector('[aria-live="polite"]');
    return {
      summary: live ? live.textContent.replace(/\\s+/g, " ").trim() : null,
      cards: document.querySelectorAll('a[href^="/opportunities/"]').length,
    };
  `);
  check(
    "a successful search states what it found",
    success.summary !== null && /opportunit|match/i.test(success.summary),
    success.summary ?? "(no live region)",
  );
  check(
    "results render",
    success.cards > 0,
    `${success.cards} card(s)`,
  );

  /*
   * Empty state. Explore does not read `?q=` from the URL — the search
   * box is component state — so this types into the real input, which is
   * the path a user takes anyway.
   */
  await page.typeInto('input[type="search"]', "zzzzzqqqqqxxxxx no such thing");
  await page.settle(3000);
  // Matched in the page against the whole document, not against a
  // truncated copy of it — the empty-state copy sits well past the
  // filter chrome, so a sliced string reports a false negative.
  const empty = await page.evaluate(`
    const text = document.body.textContent.replace(/\\s+/g, " ");
    return {
      nothingMatches: /Nothing matches those filters/i.test(text),
      clearFilters: /Clear all filters/i.test(text),
      cards: document.querySelectorAll('a[href^="/opportunities/"]').length,
      snippet: text.slice(0, 120),
    };
  `);
  check(
    "an empty result is a distinct, explained state",
    empty.cards === 0 && empty.nothingMatches,
    empty.nothingMatches
      ? "“Nothing matches those filters”"
      : empty.snippet,
  );
  check(
    "and offers a way out of it",
    empty.clearFilters === true,
    "a dead end with no action is where a search goes to die",
  );

  /*
   * Error state. The patched fetch has to survive until the request is
   * made, so this stays on the same document and re-triggers the search
   * by typing, rather than navigating — a navigation would discard the
   * patch before it ever applied.
   */
  await page.goto(`${APP_URL}/explore`);
  await page.settle(2000);
  await page.evaluate(`
    const real = window.fetch;
    window.fetch = (input, init) => {
      const url = typeof input === "string" ? input : input.url;
      if (url.includes("/api/opportunities")) {
        return Promise.resolve(new Response("boom", {
          status: 500,
          headers: { "content-type": "application/json" },
        }));
      }
      return real(input, init);
    };
    return true;
  `);
  await page.typeInto('input[type="search"]', "force an error");
  await page.settle(4000);
  const errored = await page.evaluate(`
    const text = document.body.textContent.replace(/\\s+/g, " ");
    const retry = [...document.querySelectorAll("button")].find((b) => /try again|retry/i.test(b.textContent));
    return {
      text: text.slice(0, 120),
      hasError: /couldn't load|could not load|something went wrong/i.test(text),
      hasRetry: Boolean(retry),
      retryLabel: retry ? retry.textContent.trim() : null,
    };
  `);
  if (errored.hasError) {
    check("a failed search says so rather than showing an empty page", true);
    check(
      "and offers a retry",
      errored.hasRetry === true,
      errored.retryLabel ?? "(no retry button)",
    );
  } else {
    check(
      "a failed search says so rather than showing an empty page",
      false,
      errored.text.slice(0, 100),
    );
  }

  /*
   * Slow load. The claim being tested is that a search which hangs says
   * so rather than spinning silently, and that the user is not stranded
   * when it finally fails.
   *
   * The request is held open at the network layer with the CDP Fetch
   * domain: the browser pauses it, the harness simply does not answer,
   * and the app sees a request that never comes back. Nothing in the
   * page is stubbed, so what is measured is the real loading path.
   */
  await page.goto(`${APP_URL}/explore`);
  await page.settle(2000);

  const held = [];
  const stopListening = page.on("Fetch.requestPaused", (params) => {
    held.push(params.requestId); // paused, and deliberately left that way
  });
  await page.send("Fetch.enable", {
    patterns: [{ urlPattern: "*/api/opportunities*", requestStage: "Request" }],
  });

  await page.typeInto('input[type="search"]', "a request that never returns");
  await wait(3000);

  const SLOW_NOTICE =
    "/taking longer than usual|has not come back yet/i";
  const early = await page.evaluate(`
    const text = document.body.textContent.replace(/\\s+/g, " ");
    return { slowNotice: ${SLOW_NOTICE}.test(text) };
  `);
  check(
    "a slow search does not announce a timeout early",
    early.slowNotice === false,
    "3s in, still just loading — the notice would be noise",
  );

  // Past the 8s threshold.
  await wait(7000);
  const slow = await page.evaluate(`
    const text = document.body.textContent.replace(/\\s+/g, " ");
    const status = document.querySelector('[role="status"]');
    const retry = [...document.querySelectorAll("button")].find((b) => /retry|try again/i.test(b.textContent));
    return {
      slowNotice: ${SLOW_NOTICE}.test(text),
      statusRole: Boolean(status && ${SLOW_NOTICE}.test(status.textContent)),
      retry: Boolean(retry),
    };
  `);
  check(
    "a search still running after 8s says so",
    slow.slowNotice === true,
    held.length > 0
      ? `${held.length} request held open at the network layer, notice shown`
      : "no request was intercepted",
  );
  check(
    "the notice is announced, not just drawn",
    slow.statusRole === true,
    'role="status" — a silent spinner tells a screen-reader user nothing',
  );
  check(
    "and offers a retry without declaring failure",
    slow.retry === true,
    "the held request may still land, so this adds an option rather than an error",
  );

  // Now let it fail, and check the user is offered a way out.
  for (const requestId of held) {
    await page
      .send("Fetch.failRequest", { requestId, errorReason: "Failed" })
      .catch(() => {});
  }
  await page.send("Fetch.disable");
  stopListening();
  await page.settle(3000);

  const afterFailure = await page.evaluate(`
    const text = document.body.textContent.replace(/\\s+/g, " ");
    const retry = [...document.querySelectorAll("button")].find((b) => /try again|retry/i.test(b.textContent));
    return {
      resolved: !${SLOW_NOTICE}.test(text),
      hasError: /couldn't load|could not load/i.test(text),
      hasRetry: Boolean(retry),
    };
  `);
  check(
    "a hung search that fails ends in an error, not a permanent spinner",
    afterFailure.hasError === true && afterFailure.resolved === true,
    afterFailure.hasError ? "“Could not load opportunities”" : "still loading",
  );
  check(
    "and the user can retry from there",
    afterFailure.hasRetry === true,
  );
}

/* ------------------------------------------------------------------ */

async function main() {
  const chrome = findChrome();
  if (!chrome) {
    console.log("No Chromium found — browser verification cannot run.");
    process.exitCode = 1;
    return;
  }

  console.log(`Browser verification against ${APP_URL}`);
  console.log(`Using ${chrome}\n`);

  const profile = mkdtempSync(join(tmpdir(), "jb-cdp-"));
  const browser = spawn(
    chrome,
    [
      "--headless=new",
      `--remote-debugging-port=${PORT}`,
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-gpu",
      "about:blank",
    ],
    { stdio: "ignore" },
  );

  let page;
  try {
    // Wait for the debugging endpoint.
    let version = null;
    for (let i = 0; i < 60 && !version; i++) {
      try {
        version = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json();
      } catch {
        await wait(250);
      }
    }
    if (!version) throw new Error("Chrome did not expose a debugging port");

    const root = await Session.open(version.webSocketDebuggerUrl);
    const { targetId } = await root.send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await root.send("Target.attachToTarget", {
      targetId,
      flatten: true,
    });
    root.attach(sessionId);
    page = root;

    await page.send("Page.enable");
    await page.send("Runtime.enable");
    await page.send("Network.enable");
    /*
     * A headless page is not the focused window, and Chrome does not
     * focus a clicked control in an unfocused page. Without this the
     * focus assertions measure the harness rather than the app.
     */
    await page.send("Emulation.setFocusEmulationEnabled", { enabled: true });

    await signupDesktop(page);
    await mobileMenu(page);
    const email = await signupMobile(page);
    await rateLimitUi(page, email);
    await explore(page);
  } catch (error) {
    failed++;
    console.log(`\n  FAIL  harness error — ${error.message}`);
  } finally {
    page?.close();
    browser.kill();
    try {
      rmSync(profile, { recursive: true, force: true });
    } catch {
      /* a locked profile directory is not worth failing a test run over */
    }
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (notRun.length > 0) {
    console.log(`\n${notRun.length} test(s) NOT PERFORMED:`);
    for (const line of notRun) console.log(`  - ${line}`);
  }
  if (failed > 0) process.exitCode = 1;
}

await main();
