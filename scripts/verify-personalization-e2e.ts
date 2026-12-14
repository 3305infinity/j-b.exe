import "dotenv/config";

/**
 * The personalisation surface, over real HTTP.
 *
 *     npm run dev            # in one terminal
 *     npm run verify:personalization
 *
 * Nothing is stubbed: a real account, a real session cookie, the real
 * routes, real Postgres rows. The point is to catch what the unit suite
 * cannot — a route that is not actually reachable, a guard that lets a
 * signed-out request through, a response shape the client cannot read.
 *
 * The account and everything it owns are deleted at the end.
 */
import { getPrisma } from "../src/server/db";

const APP_URL = process.env.APP_URL ?? "http://localhost:3000";

let passed = 0;
let failed = 0;

function ok(name: string, condition: boolean, detail = "") {
  if (condition) {
    passed++;
    console.log(`  PASS  ${name}`);
  } else {
    failed++;
    console.log(`  FAIL  ${name}${detail ? ` — ${detail}` : ""}`);
  }
}

function step(n: number, title: string) {
  console.log(`\n${n}. ${title}`);
}

class Browser {
  private cookies = new Map<string, string>();

  async go(path: string, init: RequestInit = {}) {
    const headers: Record<string, string> = {
      accept: "application/json",
      origin: APP_URL,
      ...((init.headers as Record<string, string>) ?? {}),
    };
    if (this.cookies.size > 0) {
      headers.cookie = [...this.cookies]
        .map(([k, v]) => `${k}=${v}`)
        .join("; ");
    }
    if (init.body) headers["content-type"] = "application/json";

    const response = await fetch(`${APP_URL}${path}`, {
      ...init,
      headers,
      redirect: "manual",
    });

    for (const line of response.headers.getSetCookie?.() ?? []) {
      const [pair] = line.split(";");
      const i = pair.indexOf("=");
      if (i > 0) {
        this.cookies.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim());
      }
    }

    const text = await response.text();
    let body: unknown = {};
    try {
      body = text ? JSON.parse(text) : {};
    } catch {
      body = {};
    }
    return { status: response.status, body: body as Record<string, never> };
  }

  get = (p: string) => this.go(p);
  post = (p: string, b: unknown) =>
    this.go(p, { method: "POST", body: JSON.stringify(b) });
  patch = (p: string, b: unknown) =>
    this.go(p, { method: "PATCH", body: JSON.stringify(b) });
  del = (p: string) => this.go(p, { method: "DELETE" });
}

async function main() {
  console.log(`Personalisation, end to end   ${APP_URL}`);

  try {
    await fetch(`${APP_URL}/api/me`, { signal: AbortSignal.timeout(5_000) });
  } catch {
    console.log(`\nNothing is listening on ${APP_URL}. Start \`npm run dev\`.`);
    process.exit(1);
  }

  const db = getPrisma();

  /* -------------------------------------------------------------------- */
  step(1, "Signed out");

  {
    const anon = new Browser();

    for (const path of [
      "/api/me/opportunities",
      "/api/notifications",
      "/api/me/notifications/settings",
    ]) {
      const response = await anon.get(path);
      ok(
        `${path} refuses an anonymous reader`,
        response.status === 401,
        `HTTP ${response.status}`,
      );
    }

    const write = await anon.post("/api/opportunities/anything/feedback", {
      action: "dismiss",
    });
    ok(
      "feedback refuses an anonymous writer",
      write.status === 401,
      `HTTP ${write.status}`,
    );
  }

  /* -------------------------------------------------------------------- */
  step(2, "Sign up");

  const me = new Browser();
  const email = `personalization-${Date.now()}@example.test`;

  const signUp = await me.post("/api/auth/sign-up/email", {
    name: "Personalisation Tester",
    email,
    password: "a password for personalisation",
  });

  ok("account created", signUp.status === 200, `HTTP ${signUp.status}`);
  if (signUp.status !== 200) {
    console.log(
      "\nCould not sign up — the sign-up rate limit is probably spent.\n" +
        "Wait an hour, or raise AUTH_SIGNUP_MAX and restart the server.",
    );
    process.exit(1);
  }

  const user = await db.user.findUnique({
    where: { email },
    select: { id: true },
  });
  if (!user) {
    console.log("\nThe account was created but is not in the database.");
    process.exit(1);
  }

  try {
    /* ------------------------------------------------------------------ */
    step(3, "An empty profile is said to be empty");

    {
      const response = await me.get("/api/me/opportunities");
      ok("the feed loads", response.status === 200, `HTTP ${response.status}`);
      ok(
        "it reports that there is nothing to match on, rather than faking matches",
        (response.body as { profileIsEmpty?: boolean }).profileIsEmpty === true,
        JSON.stringify(response.body).slice(0, 160),
      );
    }

    /* ------------------------------------------------------------------ */
    step(4, "Fill in the profile");

    {
      const update = await me.patch("/api/me", {
        gradYear: 2027,
        degree: "B.Tech",
        branch: "Computer Science",
        skills: ["python", "sql", "react"],
        preferredTypes: ["INTERNSHIP", "JOB"],
        preferredLocations: ["Bengaluru", "Remote"],
      });
      ok("profile saved", update.status === 200, `HTTP ${update.status}`);

      const feed = await me.get("/api/me/opportunities");
      const body = feed.body as unknown as {
        profileIsEmpty: boolean;
        items: { id: string; bucket: string; reasons: string[] }[];
        buckets: { id: string; count: number; because: string }[];
      };

      ok(
        "the profile is no longer reported as empty",
        body.profileIsEmpty === false,
      );
      ok(
        "every bucket carries the rule that built it",
        body.buckets.every((b) => b.because.length > 10),
      );

      const dupes = body.items.length - new Set(body.items.map((i) => i.id)).size;
      ok(
        "no opportunity appears twice in the list",
        dupes === 0,
        `${dupes} duplicate(s)`,
      );

      if (body.items.length > 0) {
        ok(
          "a matched item states what lined up",
          body.items.some((i) => i.reasons.length > 0),
          JSON.stringify(body.items[0]).slice(0, 200),
        );
      } else {
        console.log(
          "  NOTE  nothing matched this profile; the bucket assertions below are skipped.",
        );
      }
    }

    /* ------------------------------------------------------------------ */
    step(5, "Save, apply, dismiss");

    const sample = await db.opportunity.findFirst({
      where: { publication: "PUBLISHED", lifecycle: { in: ["NEW", "ACTIVE"] } },
      select: { id: true },
      orderBy: { createdAt: "desc" },
    });

    if (!sample) {
      console.log("  NOTE  the catalogue is empty; skipping.");
    } else {
      const save = await me.post(
        `/api/opportunities/${sample.id}/feedback`,
        { action: "save" },
      );
      ok("save accepted", save.status === 200, `HTTP ${save.status}`);

      const afterSave = await me.get("/api/me/opportunities?bucket=SAVED");
      const savedItems = (afterSave.body as unknown as { items: { id: string }[] })
        .items;
      ok(
        "the saved listing appears in the SAVED bucket",
        savedItems.some((i) => i.id === sample.id),
        `${savedItems.length} item(s)`,
      );

      const applied = await me.post(
        `/api/opportunities/${sample.id}/feedback`,
        { action: "applied" },
      );
      ok("applied accepted", applied.status === 200);

      const row = await db.application.findFirst({
        where: { userId: user.id, opportunityId: sample.id },
        select: { stage: true, appliedAt: true },
      });
      ok(
        "it reuses the Application model rather than a parallel store",
        row?.stage === "APPLIED" && row.appliedAt !== null,
        JSON.stringify(row),
      );

      const afterApply = await me.get("/api/me/opportunities");
      const items = (
        afterApply.body as unknown as { items: { id: string; bucket: string }[] }
      ).items;
      const appearances = items.filter((i) => i.id === sample.id);
      ok(
        "a listing that is both saved and applied appears exactly once",
        appearances.length === 1,
        `${appearances.length} appearance(s)`,
      );
      ok(
        "...in the APPLIED bucket, because that is the stronger action",
        appearances[0]?.bucket === "APPLIED",
        appearances[0]?.bucket,
      );

      const dismiss = await me.post(
        `/api/opportunities/${sample.id}/feedback`,
        { action: "dismiss", reason: "Wrong location" },
      );
      ok("dismiss accepted", dismiss.status === 200);

      const afterDismiss = await me.get("/api/me/opportunities");
      const stillThere = (
        afterDismiss.body as unknown as { items: { id: string }[] }
      ).items.some((i) => i.id === sample.id);
      ok("a dismissed listing leaves the list", !stillThere);

      const dismissed = await me.post("/api/me/opportunities", {
        action: "list-dismissed",
      });
      ok(
        "it is listed on the dismissed page, so the decision is reversible",
        (
          dismissed.body as unknown as { items: { id: string }[] }
        ).items.some((i) => i.id === sample.id),
      );

      await me.post(`/api/opportunities/${sample.id}/feedback`, {
        action: "undismiss",
      });
      const restored = await me.get("/api/me/opportunities");
      ok(
        "restoring brings it back",
        (restored.body as unknown as { items: { id: string }[] }).items.some(
          (i) => i.id === sample.id,
        ),
      );
    }

    /* ------------------------------------------------------------------ */
    step(6, "Saved searches");

    {
      const created = await me.post("/api/alerts", {
        name: "Bengaluru internships",
        query: "type=INTERNSHIP&scope=india",
      });
      ok("a saved search is created", created.status === 200);

      const alertId = (created.body as unknown as { id: string }).id;

      const list = await me.get("/api/alerts");
      const listed = list.body as unknown as {
        deliveryEnabled: boolean;
        emailDelivers: boolean;
        items: { frequency: string }[];
      };

      ok(
        "the list no longer claims delivery is unbuilt",
        listed.deliveryEnabled === true,
      );
      ok(
        "it reports honestly whether email can actually leave this server",
        typeof listed.emailDelivers === "boolean",
        String(listed.emailDelivers),
      );
      ok(
        "a new saved search defaults to the digest, not to instant mail",
        listed.items[0]?.frequency === "DAILY",
        listed.items[0]?.frequency,
      );

      const changed = await me.patch("/api/alerts", {
        id: alertId,
        frequency: "WEEKLY",
      });
      ok(
        "the frequency can be changed",
        (changed.body as unknown as { frequency: string }).frequency ===
          "WEEKLY",
        `HTTP ${changed.status}`,
      );

      const bad = await me.patch("/api/alerts", {
        id: alertId,
        frequency: "HOURLY",
      });
      ok(
        "an unsupported frequency is rejected",
        bad.status === 400,
        `HTTP ${bad.status}`,
      );

      const other = await me.patch("/api/alerts", {
        id: "someone-elses-alert-id",
        frequency: "DAILY",
      });
      ok(
        "another user's saved search cannot be edited",
        other.status === 404,
        `HTTP ${other.status}`,
      );
    }

    /* ------------------------------------------------------------------ */
    step(7, "Notification preferences");

    {
      const defaults = await me.get("/api/me/notifications/settings");
      const body = defaults.body as unknown as {
        settings: { channels: { inApp: boolean }; digest: string };
        capabilities: { emailDelivers: boolean; emailableKinds: string[] };
      };

      ok("settings load", defaults.status === 200);
      ok(
        "the server states what it can actually deliver",
        typeof body.capabilities.emailDelivers === "boolean",
      );
      ok(
        "individual new matches are not in the emailable set",
        !body.capabilities.emailableKinds.includes("NEW_MATCH"),
        body.capabilities.emailableKinds.join(","),
      );

      const saved = await me.patch("/api/me/notifications/settings", {
        digest: "WEEKLY",
        kinds: { DEADLINE: false },
        evil: "should not persist",
      });

      const next = (saved.body as unknown as { settings: Record<string, unknown> })
        .settings;

      ok("a preference change is saved", next.digest === "WEEKLY");
      ok("an unknown key is not persisted", !("evil" in next));

      const stored = await db.user.findUnique({
        where: { id: user.id },
        select: { notificationSettings: true },
      });
      ok(
        "it is written to the account, not to the browser",
        (stored?.notificationSettings as { digest?: string })?.digest ===
          "WEEKLY",
        JSON.stringify(stored?.notificationSettings).slice(0, 120),
      );
    }

    /* ------------------------------------------------------------------ */
    step(8, "Notifications");

    {
      await db.notification.create({
        data: {
          userId: user.id,
          kind: "DEADLINE",
          title: "A test notification",
          body: "Raised directly for this check.",
          dedupeKey: `e2e:${user.id}:${Date.now()}`,
          deliveries: { create: [{ channel: "IN_APP", status: "SENT" }] },
        },
      });

      const list = await me.get("/api/notifications");
      const body = list.body as unknown as {
        items: Record<string, unknown>[];
        unreadCount: number;
      };

      ok("the notification is returned", body.items.length === 1);
      ok("it is counted as unread", body.unreadCount === 1);
      ok(
        "no email address appears anywhere in the payload",
        !JSON.stringify(body).includes(email),
      );
      ok(
        "no delivery error string is exposed to the reader",
        !("lastError" in (body.items[0] ?? {})),
        Object.keys(body.items[0] ?? {}).join(","),
      );

      const id = body.items[0].id as string;
      await me.patch("/api/notifications", { ids: [id] });

      const after = await me.get("/api/notifications");
      ok(
        "marking read is persisted on the server",
        (after.body as unknown as { unreadCount: number }).unreadCount === 0,
      );

      const stranger = new Browser();
      const peek = await stranger.get("/api/notifications");
      ok(
        "a signed-out reader gets nothing",
        peek.status === 401,
        `HTTP ${peek.status}`,
      );
    }
  } finally {
    await db.user.deleteMany({ where: { email } });
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
