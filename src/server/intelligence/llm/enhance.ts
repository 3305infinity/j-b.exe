import {
  getBudgetTracker,
  type BudgetTracker,
} from "@/server/intelligence/llm/budget";
import { getLlmConfig } from "@/server/intelligence/llm/config";
import {
  GroqAuthError,
  GroqRateLimitError,
} from "@/server/intelligence/llm/groq";
import {
  completeWithUsage,
  getLlmProvider,
  type LlmProvider,
} from "@/server/intelligence/llm/provider";
import { resolveSkill } from "@/server/intelligence/taxonomy/skills";
import {
  isKnown,
  type Evidence,
  type ExtractedSkill,
  type JobIntelligence,
} from "@/server/intelligence/types";

/**
 * Optional LLM gap-filling.
 *
 * Three hard rules, enforced in code rather than only in the prompt:
 *
 *  1. **It only fills gaps.** A field the rules extractor already resolved is
 *     never overwritten, so a hallucination cannot replace a value that has
 *     real evidence behind it.
 *  2. **Every value needs a verbatim quote.** The model must return a snippet,
 *     and that snippet must actually appear in the description. If it does
 *     not, the value is discarded — this is the main hallucination guard.
 *  3. **It is never load-bearing.** Timeouts, retries and malformed output
 *     all end the same way: return the rules result unchanged.
 */

/** Sleep helper for throttling and backoff. */
function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Exponential backoff with jitter, so retries do not synchronise. */
function backoff(attempt: number, baseMs = 800, capMs = 20_000): number {
  const exponential = Math.min(capMs, baseMs * 2 ** attempt);
  return Math.round(exponential / 2 + Math.random() * (exponential / 2));
}

const SYSTEM_PROMPT = `You extract structured facts from job descriptions.

Rules you must follow exactly:
- Only report information explicitly stated in the description.
- For every field you report, include a "snippet": a VERBATIM quote copied
  character-for-character from the description that proves the value.
- If a field is not stated, use null. Never guess, never infer, never use
  general knowledge about the company or role.
- Do not infer graduation batches, CGPA, salary or deadlines from context.

Respond with a single JSON object and nothing else. No markdown fence, no
commentary.`;

interface LlmFieldResponse {
  value: unknown;
  snippet: string | null;
}

interface LlmExtractionResponse {
  gradBatches?: LlmFieldResponse | null;
  minCgpa?: LlmFieldResponse | null;
  maxBacklogs?: LlmFieldResponse | null;
  degrees?: LlmFieldResponse | null;
  branches?: LlmFieldResponse | null;
  durationMonths?: LlmFieldResponse | null;
  deadline?: LlmFieldResponse | null;
  requiredDocuments?: LlmFieldResponse | null;
  requiredSkills?: { value: string[]; snippet: string | null } | null;
  preferredSkills?: { value: string[]; snippet: string | null } | null;
}

/** Strips a markdown fence if the model added one despite instructions. */
export function stripFence(text: string): string {
  const trimmed = text.trim();
  const fence = /^```(?:json)?\s*([\s\S]*?)\s*```$/.exec(trimmed);
  return fence ? fence[1].trim() : trimmed;
}

/**
 * Parses the model's reply.
 *
 * Returns null on anything malformed rather than throwing, because a bad
 * response must degrade to "no enhancement", not to a failed extraction.
 */
export function parseLlmResponse(text: string): LlmExtractionResponse | null {
  try {
    const parsed: unknown = JSON.parse(stripFence(text));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    return parsed as LlmExtractionResponse;
  } catch {
    return null;
  }
}

/**
 * The hallucination guard: a quote must really be in the description.
 *
 * Whitespace is normalised because models reflow text, but the words
 * themselves must match.
 */
export function snippetIsGrounded(
  snippet: string | null | undefined,
  description: string,
): boolean {
  if (!snippet || snippet.trim().length < 8) return false;

  const normalise = (s: string) => s.replace(/\s+/g, " ").trim().toLowerCase();
  return normalise(description).includes(normalise(snippet));
}

function buildField<T>(
  response: LlmFieldResponse | null | undefined,
  description: string,
  validate: (value: unknown) => T | null,
): Evidence<T> | null {
  if (!response || response.value === null || response.value === undefined) {
    return null;
  }

  const value = validate(response.value);
  if (value === null) return null;

  if (!snippetIsGrounded(response.snippet, description)) return null;

  return {
    value,
    snippet: response.snippet!,
    offset: null,
    // Capped below the rules extractor's typical confidence: a model quote is
    // good evidence, but a regex that matched a known pattern is better.
    confidence: 0.7,
    method: "llm",
    assertion: "explicit",
    note: "Extracted by language model and verified against the description",
  };
}

/* ----------------------------- field validators --------------------------- */

const asYearArray = (v: unknown): number[] | null => {
  if (!Array.isArray(v)) return null;
  const years = v
    .map(Number)
    .filter((n) => Number.isInteger(n) && n >= 2018 && n <= 2034);
  return years.length > 0 ? [...new Set(years)].sort() : null;
};

const asCgpa = (v: unknown): number | null => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 && n <= 10 ? n : null;
};

const asBacklogs = (v: unknown): number | null => {
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 && n <= 20 ? n : null;
};

const asStringArray = (v: unknown): string[] | null => {
  if (!Array.isArray(v)) return null;
  const items = v
    .filter((x): x is string => typeof x === "string")
    .map((s) => s.trim())
    .filter((s) => s.length > 0 && s.length <= 80);
  return items.length > 0 ? items : null;
};

const asMonths = (v: unknown): number | null => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 && n <= 36 ? n : null;
};

const asIsoDate = (v: unknown): string | null => {
  if (typeof v !== "string") return null;
  const ms = Date.parse(v);
  if (Number.isNaN(ms)) return null;
  const year = new Date(ms).getUTCFullYear();
  if (year < 2020 || year > 2100) return null;
  return new Date(ms).toISOString();
};

/* -------------------------------------------------------------------------- */

export interface EnhanceResult {
  intelligence: JobIntelligence;
  /** What the LLM actually contributed. */
  filled: string[];
  /** Values the model proposed that failed validation or grounding. */
  rejected: string[];
  /** Set when the LLM was skipped or failed; extraction still succeeded. */
  skippedReason?: string;
  /** Tokens spent, when the provider reported them. */
  usage?: { promptTokens: number; completionTokens: number; totalTokens: number };
  /** The model that actually answered. */
  model?: string;
}

function gapsIn(intel: JobIntelligence): string[] {
  const gaps: string[] = [];
  if (!isKnown(intel.eligibility.gradBatches)) gaps.push("gradBatches");
  if (!isKnown(intel.eligibility.minCgpa)) gaps.push("minCgpa");
  if (!isKnown(intel.eligibility.maxBacklogs)) gaps.push("maxBacklogs");
  if (!isKnown(intel.eligibility.degrees)) gaps.push("degrees");
  if (!isKnown(intel.eligibility.branches)) gaps.push("branches");
  if (!isKnown(intel.durationMonths)) gaps.push("durationMonths");
  if (!isKnown(intel.deadline)) gaps.push("deadline");
  if (!isKnown(intel.requiredDocuments)) gaps.push("requiredDocuments");
  if (intel.requiredSkills.length === 0) gaps.push("requiredSkills");
  return gaps;
}

/** Runs `fn` with a timeout that always rejects rather than hanging. */
async function withTimeout<T>(
  fn: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    return await Promise.race([
      fn(controller.signal),
      new Promise<never>((_, reject) =>
        setTimeout(
          () => reject(new Error(`LLM timed out after ${timeoutMs}ms`)),
          timeoutMs,
        ),
      ),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function enhanceWithLlm(
  intel: JobIntelligence,
  options: {
    provider?: LlmProvider;
    timeoutMs?: number;
    maxAttempts?: number;
    budget?: BudgetTracker | null;
    opportunityId?: string;
    /**
     * The listing text to extract from, when the caller already has it.
     *
     * `JobIntelligence.sourceDescription` is a verbatim copy of
     * `Opportunity.descriptionText`, and storing both doubled the cost of
     * the largest text in the database, so the copy is pruned once a
     * record is extracted. A live pipeline run is unaffected — it builds
     * its intelligence from the input it was handed, so the field is
     * populated — but a caller re-enhancing a record loaded back from the
     * store will find it null and should pass the opportunity's own
     * description here.
     *
     * Without it such a call skips rather than misbehaves: an absent
     * description falls under the length guard below and returns a
     * skip reason, never a model call with nothing to read.
     */
    sourceText?: string | null;
  } = {},
): Promise<EnhanceResult> {
  const config = getLlmConfig();
  const provider = options.provider ?? getLlmProvider();
  const timeoutMs = options.timeoutMs ?? config.limits.timeoutMs;
  const maxAttempts = options.maxAttempts ?? config.limits.maxAttempts;

  // Budget tracking is skipped entirely when a stub provider is injected
  // without one, so the existing offline tests keep their exact behaviour.
  const budget =
    options.budget === null
      ? null
      : (options.budget ?? (options.provider ? null : await getBudgetTracker()));

  const description = options.sourceText ?? intel.sourceDescription ?? "";

  if (!provider.available) {
    return {
      intelligence: intel,
      filled: [],
      rejected: [],
      skippedReason: "No LLM provider configured",
    };
  }

  if (description.trim().length < 80) {
    return {
      intelligence: intel,
      filled: [],
      rejected: [],
      skippedReason: "Description too short to be worth a model call",
    };
  }

  const gaps = gapsIn(intel);
  if (gaps.length === 0) {
    return {
      intelligence: intel,
      filled: [],
      rejected: [],
      skippedReason: "Rules extraction left no gaps",
    };
  }

  /* --- free-tier budget gate ------------------------------------------ */
  if (budget) {
    const decision = await budget.check();
    if (!decision.allowed) {
      // Running out of quota is a normal, handled state: rules extraction
      // already produced a usable record, so we return it unchanged.
      return {
        intelligence: intel,
        filled: [],
        rejected: [],
        skippedReason: `LLM budget: ${decision.reason}`,
      };
    }
  }

  const user = [
    `Extract these fields: ${gaps.join(", ")}.`,
    "",
    "Return JSON shaped like:",
    '{"<field>": {"value": <value or null>, "snippet": "<verbatim quote>"}}',
    "",
    "Job description:",
    "---",
    description.slice(0, config.limits.maxDescriptionChars),
    "---",
  ].join("\n");

  let lastError: unknown;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    // Stay under the free-tier request rate.
    if (budget) {
      const wait = budget.throttleDelayMs();
      if (wait > 0) await sleep(wait);
    }

    /*
     * Claim the request immediately before making it.
     *
     * Inside the loop rather than outside, because a retry is a second
     * request to the provider and has to be a second claim: the gate
     * above runs once, so a single check could otherwise authorise
     * `maxAttempts` calls. And `reserve()` rather than `check()`,
     * because the gap between deciding and spending is exactly where two
     * workers both pass a limit that only had room for one.
     *
     * A tracker with no `reserve()` falls back to the older behaviour
     * rather than being bypassed.
     */
    let reserved = false;
    if (budget) {
      const claim = budget.reserve
        ? await budget.reserve()
        : await budget.check();
      if (!claim.allowed) {
        return {
          intelligence: intel,
          filled: [],
          rejected: [],
          skippedReason: `LLM budget: ${claim.reason}`,
        };
      }
      reserved = Boolean(budget.reserve);
    }

    const started = Date.now();

    try {
      const completion = await withTimeout(
        (signal) =>
          completeWithUsage(provider, {
            system: SYSTEM_PROMPT,
            user,
            maxTokens: config.limits.maxTokensPerJob,
            signal,
          }),
        timeoutMs,
      );

      const usage = completion.usage ?? {
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
      };

      const parsed = completion.truncated
        ? null
        : parseLlmResponse(completion.text);

      await budget?.record({
        provider: provider.id,
        model: completion.model ?? "unknown",
        opportunityId: options.opportunityId ?? intel.opportunityId,
        usage,
        latencyMs: completion.latencyMs ?? Date.now() - started,
        status: parsed ? "ok" : "rejected",
        // Already counted by reserve(); only the token totals are new.
        reserved,
        error: completion.truncated
          ? "Completion truncated at the token ceiling"
          : parsed
            ? null
            : "Malformed JSON",
      });

      if (!parsed) {
        lastError = new Error(
          completion.truncated
            ? "Model output truncated at the token limit"
            : "Malformed JSON from model",
        );
        continue;
      }

      const applied = applyLlmResponse(intel, parsed, description);
      return { ...applied, usage, model: completion.model };
    } catch (error) {
      lastError = error;

      const isRateLimit = error instanceof GroqRateLimitError;
      const isAuth = error instanceof GroqAuthError;

      await budget?.record({
        provider: provider.id,
        model: config.groq.model,
        opportunityId: options.opportunityId ?? intel.opportunityId,
        usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
        latencyMs: Date.now() - started,
        status: isRateLimit ? "rate-limited" : "error",
        // A failed call still spent the attempt against the provider.
        reserved,
        error: error instanceof Error ? error.message : String(error),
      });

      if (isRateLimit) {
        // Honour the provider's own retry-after rather than guessing.
        const retryAfterMs = error.retryAfterMs ?? backoff(attempt);
        await budget?.noteRateLimit(retryAfterMs);
        // Do not burn the remaining attempts waiting out a long window.
        if (retryAfterMs > timeoutMs) break;
        await sleep(retryAfterMs);
        continue;
      }

      // A bad key will never succeed; retrying wastes quota and time.
      if (isAuth) break;

      if (attempt < maxAttempts - 1) await sleep(backoff(attempt));
    }
  }

  // Every path out of a failure returns the rules result intact.
  return {
    intelligence: intel,
    filled: [],
    rejected: [],
    skippedReason: `LLM unavailable after ${maxAttempts} attempt(s): ${
      lastError instanceof Error ? lastError.message : String(lastError)
    }`,
  };
}

/** Merges a validated response into the intelligence record. */
export function applyLlmResponse(
  intel: JobIntelligence,
  parsed: LlmExtractionResponse,
  description: string,
): EnhanceResult {
  const filled: string[] = [];
  const rejected: string[] = [];
  const next: JobIntelligence = {
    ...intel,
    eligibility: { ...intel.eligibility },
  };

  const tryField = <T>(
    key: string,
    response: LlmFieldResponse | null | undefined,
    validate: (v: unknown) => T | null,
    assign: (field: Evidence<T>) => void,
    alreadyKnown: boolean,
  ) => {
    if (response === null || response === undefined) return;
    // Never overwrite something the rules extractor already proved.
    if (alreadyKnown) return;

    const field = buildField(response, description, validate);
    if (field) {
      assign(field);
      filled.push(key);
    } else if (response.value !== null && response.value !== undefined) {
      rejected.push(key);
    }
  };

  tryField("gradBatches", parsed.gradBatches, asYearArray, (f) => {
    next.eligibility.gradBatches = f;
  }, isKnown(intel.eligibility.gradBatches));

  tryField("minCgpa", parsed.minCgpa, asCgpa, (f) => {
    next.eligibility.minCgpa = f;
  }, isKnown(intel.eligibility.minCgpa));

  tryField("maxBacklogs", parsed.maxBacklogs, asBacklogs, (f) => {
    next.eligibility.maxBacklogs = f;
  }, isKnown(intel.eligibility.maxBacklogs));

  tryField("degrees", parsed.degrees, asStringArray, (f) => {
    next.eligibility.degrees = f;
  }, isKnown(intel.eligibility.degrees));

  tryField("branches", parsed.branches, asStringArray, (f) => {
    next.eligibility.branches = f;
  }, isKnown(intel.eligibility.branches));

  tryField("durationMonths", parsed.durationMonths, asMonths, (f) => {
    next.durationMonths = f;
  }, isKnown(intel.durationMonths));

  tryField("deadline", parsed.deadline, asIsoDate, (f) => {
    next.deadline = f;
  }, isKnown(intel.deadline));

  tryField("requiredDocuments", parsed.requiredDocuments, asStringArray, (f) => {
    next.requiredDocuments = f;
  }, isKnown(intel.requiredDocuments));

  /* --- skills: resolved through the taxonomy, grounded like everything else */
  const addSkills = (
    response: { value: string[]; snippet: string | null } | null | undefined,
    requirement: "REQUIRED" | "PREFERRED",
    key: string,
  ) => {
    if (!response?.value?.length) return;

    if (!snippetIsGrounded(response.snippet, description)) {
      rejected.push(key);
      return;
    }

    const existing = new Set([
      ...next.requiredSkills.map((s) => s.skillId),
      ...next.preferredSkills.map((s) => s.skillId),
    ]);

    const added: ExtractedSkill[] = [];

    for (const term of response.value) {
      const skill = resolveSkill(term);
      if (!skill || existing.has(skill.id)) continue;

      added.push({
        skillId: skill.id,
        name: skill.name,
        category: skill.category,
        requirement,
        matchedTerm: term,
        snippet: response.snippet,
        confidence: 0.65,
        method: "llm",
      });
      existing.add(skill.id);
    }

    if (added.length === 0) return;

    if (requirement === "REQUIRED") {
      next.requiredSkills = [...next.requiredSkills, ...added];
    } else {
      next.preferredSkills = [...next.preferredSkills, ...added];
    }
    filled.push(key);
  };

  addSkills(parsed.requiredSkills, "REQUIRED", "requiredSkills");
  addSkills(parsed.preferredSkills, "PREFERRED", "preferredSkills");

  if (filled.length > 0) {
    next.pipeline = [...new Set([...intel.pipeline, "llm"])];
    next.unknownFields = intel.unknownFields.filter((f) => !filled.includes(f));
  }

  if (rejected.length > 0) {
    next.warnings = [
      ...intel.warnings,
      `Discarded ungrounded or invalid LLM values: ${rejected.join(", ")}`,
    ];
  }

  return { intelligence: next, filled, rejected };
}
