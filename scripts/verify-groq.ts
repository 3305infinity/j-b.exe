/**
 * Real-API verification for the Groq provider.
 *
 *   npm run verify:groq
 *
 * Makes actual requests to Groq's free tier. Without GROQ_API_KEY it reports
 * SKIPPED and exits 0 — it never pretends the integration passed when no call
 * was made.
 *
 * Steps:
 *   1. configuration validation
 *   2. authentication
 *   3. model availability
 *   4. a minimal test completion
 *   5. structured extraction from a real job description
 *   6. evidence validated against that description
 *   7. persistence
 *   8. token usage and quota reporting
 */
import "dotenv/config";

import {
  MemoryBudgetTracker,
  getBudgetTracker,
} from "../src/server/intelligence/llm/budget";
import {
  describeLlmConfig,
  getLlmConfig,
  resetLlmConfig,
} from "../src/server/intelligence/llm/config";
import { runRulesExtraction } from "../src/server/intelligence/extract";
import { GroqAuthError, GroqProvider } from "../src/server/intelligence/llm/groq";
import { enhanceWithLlm, snippetIsGrounded } from "../src/server/intelligence/llm/enhance";
import { processListing } from "../src/server/intelligence/pipeline";
import { createIntelligenceStore } from "../src/server/intelligence/store";

let failures = 0;
let checks = 0;

function ok(name: string, detail = "") {
  checks++;
  console.log(`  \x1b[32m✓\x1b[0m ${name}${detail ? `  \x1b[2m${detail}\x1b[0m` : ""}`);
}

function bad(name: string, detail = "") {
  checks++;
  failures++;
  console.log(`  \x1b[31m✗\x1b[0m ${name}${detail ? `  ${detail}` : ""}`);
}

function check(condition: boolean, name: string, detail = "") {
  if (condition) ok(name, detail);
  else bad(name, detail);
  return condition;
}

function section(title: string) {
  console.log(`\n\x1b[1m${title}\x1b[0m`);
}

/**
 * A description with eligibility phrased so the rules extractor misses it:
 * "cgpa"/"gpa" never appear, and the batch is written in prose. That leaves a
 * genuine gap, so anything filled here was filled by the model.
 */
const JOB_DESCRIPTION = [
  "About the role",
  "We are hiring a Platform Engineering Intern to join the infrastructure team.",
  "",
  "What you will do",
  "- Build and operate deployment tooling used by every engineer",
  "- Write runbooks and participate in a supported on-call rotation",
  "",
  "Who can apply",
  "Students finishing their degree in the summer of 2028 are eligible to apply.",
  "Applicants should hold a cumulative grade point average of at least 7.4 out of 10.",
  "Candidates must have cleared every subject with no pending re-examinations.",
  "",
  "Logistics",
  "This is a six month placement based in Bengaluru, with a stipend of INR 45,000 per month.",
  "Send your resume and a link to your GitHub profile to apply.",
].join("\n");

async function main() {
  console.log("\n\x1b[1mGroq provider verification\x1b[0m");

  resetLlmConfig();
  const config = getLlmConfig();

  /* ------------------------------------------------------------------ */
  section("1. Configuration");

  const described = describeLlmConfig(config);
  console.log(`  provider   ${described.provider}`);
  console.log(`  model      ${described.model ?? "(none)"}`);
  console.log(`  base URL   ${described.baseUrl ?? "(none)"}`);
  console.log(`  key set    ${described.apiKeyConfigured}`);
  console.log(
    `  budgets    ${config.limits.dailyRequestBudget} requests/day, ${config.limits.dailyTokenBudget} tokens/day`,
  );

  for (const error of config.errors) console.log(`  \x1b[31m!\x1b[0m ${error}`);
  for (const warning of config.warnings) console.log(`  \x1b[33m!\x1b[0m ${warning}`);

  /* ------------------------------------------------------------------ */
  section("2. Live endpoint reachability");

  /*
   * Runs with or without a key. An invalid key against the real service
   * proves the base URL, the route and the auth-error path for real — which
   * is worth confirming even when the authenticated path cannot be.
   */
  const probe = new GroqProvider({
    ...config,
    enabled: true,
    groq: {
      ...config.groq,
      apiKey: "gsk_" + "0".repeat(40),
    },
  });

  try {
    await probe.listModels();
    bad("an invalid key was accepted", "expected a 401");
  } catch (error) {
    check(
      error instanceof GroqAuthError,
      "live Groq endpoint reachable and rejects an invalid key as expected",
      error instanceof Error ? error.message.slice(0, 90) : String(error),
    );
  }

  if (!process.env.GROQ_API_KEY) {
    console.log(
      "\n\x1b[33mSKIPPED\x1b[0m — GROQ_API_KEY is not set, so no real API call was made.",
    );
    console.log(
      "The integration is therefore UNVERIFIED against the live API. To verify:",
    );
    console.log("  1. Get a free key at https://console.groq.com");
    console.log("  2. Add to .env:");
    console.log("       LLM_PROVIDER=groq");
    console.log("       GROQ_API_KEY=gsk_...");
    console.log("       GROQ_MODEL=openai/gpt-oss-20b");
    console.log("       LLM_ENABLED=true");
    console.log("  3. npm run verify:groq\n");
    console.log(
      "Rules-only extraction is unaffected and remains fully tested.\n",
    );
    process.exit(0);
  }

  if (config.provider !== "groq") {
    bad(
      "LLM_PROVIDER is not groq",
      `got "${config.provider}" — set LLM_PROVIDER=groq to verify the integration`,
    );
    process.exit(1);
  }

  check(config.enabled, "configuration is valid and the provider is enabled");

  const provider = new GroqProvider(config);

  /* ------------------------------------------------------------------ */
  section("3. Authentication & model availability");

  let models: string[] = [];
  try {
    models = await provider.listModels();
    ok("authenticated against the live Groq API", `${models.length} models reachable`);
  } catch (error) {
    bad(
      "authentication failed",
      error instanceof Error ? error.message : String(error),
    );
    process.exit(1);
  }

  const target = config.groq.model;
  if (models.includes(target)) {
    ok(`configured model is available`, target);
  } else {
    bad(
      `configured model "${target}" is not in the account's model list`,
      `available: ${models.slice(0, 6).join(", ")}${models.length > 6 ? ", ..." : ""}`,
    );
  }

  /* ------------------------------------------------------------------ */
  section("4. Minimal completion");

  let minimalTokens = 0;
  try {
    const minimal = await provider.completeDetailed({
      system: 'Reply with exactly {"ok":true} and nothing else.',
      user: "Respond now.",
      maxTokens: 50,
    });

    minimalTokens = minimal.usage?.totalTokens ?? 0;
    const parsed = JSON.parse(minimal.text.replace(/^```(?:json)?|```$/g, "").trim());

    check(parsed.ok === true, "model returned valid structured JSON", minimal.text.trim());
    ok(
      "token usage reported",
      `${minimal.usage?.promptTokens ?? 0} prompt + ${minimal.usage?.completionTokens ?? 0} completion = ${minimalTokens}`,
    );
    if (minimal.rateLimits) {
      ok(
        "rate-limit headers received",
        `requests left: ${minimal.rateLimits.remainingRequests ?? "?"}, tokens left: ${minimal.rateLimits.remainingTokens ?? "?"}`,
      );
    }
  } catch (error) {
    bad(
      "minimal completion failed",
      error instanceof Error ? error.message : String(error),
    );
    process.exit(1);
  }

  /* ------------------------------------------------------------------ */
  section("5. Structured extraction from a real job description");

  const rulesOnly = runRulesExtraction({
    opportunityId: "groq-verify-1",
    title: "Platform Engineering Intern",
    descriptionText: JOB_DESCRIPTION,
    applicationUrl: "https://example.com/apply",
  });

  const rulesGaps = rulesOnly.unknownFields.slice();
  ok(
    "rules-only baseline",
    `confidence ${rulesOnly.overallConfidence}, gaps: ${rulesGaps.join(", ") || "none"}`,
  );

  const budget = new MemoryBudgetTracker();
  const enhanced = await enhanceWithLlm(rulesOnly, { provider, budget });

  if (enhanced.skippedReason) {
    bad("the model was not called", enhanced.skippedReason);
  } else {
    ok("model call completed", `filled: ${enhanced.filled.join(", ") || "nothing"}`);
  }

  const llmTokens = enhanced.usage?.totalTokens ?? 0;
  ok(
    "extraction token usage",
    `${enhanced.usage?.promptTokens ?? 0} prompt + ${enhanced.usage?.completionTokens ?? 0} completion = ${llmTokens}`,
  );

  /* ------------------------------------------------------------------ */
  section("6. Evidence validation");

  const intel = enhanced.intelligence;

  const evidenceFields: [string, { value: unknown; snippet: string | null; method: string }][] = [
    ["gradBatches", intel.eligibility.gradBatches],
    ["minCgpa", intel.eligibility.minCgpa],
    ["maxBacklogs", intel.eligibility.maxBacklogs],
    ["degrees", intel.eligibility.degrees],
    ["branches", intel.eligibility.branches],
    ["durationMonths", intel.durationMonths],
    ["deadline", intel.deadline],
    ["requiredDocuments", intel.requiredDocuments],
  ];

  let groundedCount = 0;
  let llmSourced = 0;

  for (const [key, field] of evidenceFields) {
    if (field.value === null) continue;

    if (field.method === "llm") {
      llmSourced++;
      const grounded = snippetIsGrounded(field.snippet, JOB_DESCRIPTION);
      if (grounded) groundedCount++;
      check(
        grounded,
        `${key} evidence quote exists verbatim in the description`,
        `"${(field.snippet ?? "").slice(0, 70)}"`,
      );
    }
  }

  if (llmSourced === 0) {
    ok(
      "no LLM-sourced values to validate",
      "the rules extractor had already resolved everything it could",
    );
  }

  check(
    groundedCount === llmSourced,
    "every model-supplied value is backed by a real quote",
    `${groundedCount}/${llmSourced}`,
  );

  check(
    enhanced.rejected.length === 0 ||
      intel.warnings.some((w) => w.includes("ungrounded")),
    "any rejected value is recorded as a warning",
    enhanced.rejected.join(", ") || "none rejected",
  );

  // The non-negotiables, verified against live model output.
  check(
    intel.inferredSkills.every((s) => s.requirement === "INFERRED"),
    "the model did not turn an inferred skill into a requirement",
  );
  check(
    intel.compensation.kind !== "unpaid",
    "the model did not invent an unpaid classification",
    intel.compensation.kind,
  );

  const cgpa = intel.eligibility.minCgpa.value;
  check(
    cgpa === null || (cgpa > 0 && cgpa <= 10),
    "any CGPA returned is within a plausible range",
    String(cgpa),
  );

  const batches = intel.eligibility.gradBatches.value;
  check(
    batches === null || batches.every((y) => y >= 2018 && y <= 2034),
    "any graduation batch returned is plausible",
    JSON.stringify(batches),
  );

  /* ------------------------------------------------------------------ */
  section("7. Persistence");

  const store = await createIntelligenceStore();
  const result = await processListing(
    {
      opportunityId: "groq-verify-1",
      title: "Platform Engineering Intern",
      descriptionText: JOB_DESCRIPTION,
      applicationUrl: "https://example.com/apply",
    },
    { store, llmProvider: provider, force: true },
  );

  check(result.outcome === "extracted", "extraction persisted", result.outcome);

  const stored = await store.get("groq-verify-1");
  check(stored !== null, "record is readable back from the store");
  check(
    stored?.pipeline.includes("rules") === true,
    "the rules stage is recorded in the pipeline",
    (stored?.pipeline ?? []).join(" + "),
  );

  const history = await store.listExtractionHistory("groq-verify-1");
  check(history.length > 0, "extraction history written", `${history.length} attempt(s)`);

  /* ------------------------------------------------------------------ */
  section("8. Quota and usage");

  const status = await budget.status();
  console.log(`  requests used    ${status.requestsUsed}/${status.requestBudget}`);
  console.log(`  tokens used      ${status.tokensUsed}/${status.tokenBudget}`);
  console.log(`  budget exhausted ${status.exhausted}`);

  const shared = await getBudgetTracker();
  const sharedStatus = await shared.status();
  console.log(
    `  process tracker  ${sharedStatus.requestsUsed} request(s) today (${process.env.INGESTION_STORE === "prisma" ? "persisted" : "in-memory"})`,
  );

  check(status.requestsUsed > 0, "requests were metered against the budget");
  check(
    budget.recentRequests().every((r) => r.model.length > 0),
    "usage log records the model for each call",
  );

  /* ------------------------------------------------------------------ */
  section("9. Comparison with rules-only");

  const resolvedByLlm = rulesGaps.filter(
    (gap) => !intel.unknownFields.includes(gap),
  );

  console.log(`  rules-only gaps   ${rulesGaps.length}  (${rulesGaps.join(", ") || "none"})`);
  console.log(`  after Groq        ${intel.unknownFields.length}  (${intel.unknownFields.join(", ") || "none"})`);
  console.log(
    `  resolved by model ${resolvedByLlm.length}  (${resolvedByLlm.join(", ") || "none"})`,
  );
  console.log(
    `  confidence        ${rulesOnly.overallConfidence} -> ${intel.overallConfidence}`,
  );
  console.log(`  total tokens      ${minimalTokens + llmTokens}`);
}

main()
  .then(() => {
    console.log(
      failures === 0
        ? `\n\x1b[32mGroq integration verified against the live API.\x1b[0m ${checks} checks passed.\n`
        : `\n\x1b[31m${failures} of ${checks} checks failed.\x1b[0m\n`,
    );
    process.exit(failures === 0 ? 0 : 1);
  })
  .catch((error) => {
    console.error(`\n\x1b[31mVerification crashed:\x1b[0m`, error?.message ?? error);
    process.exit(1);
  });
