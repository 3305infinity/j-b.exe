/**
 * LLM configuration, validated once at startup.
 *
 * Two rules shape this module:
 *
 *  1. **Never silently switch providers.** An unrecognised `LLM_PROVIDER`, or
 *     the name of a paid provider, is a hard configuration error — not a
 *     reason to quietly fall back to something that bills. The only valid
 *     values are `groq` and `rules-only`.
 *
 *  2. **Never cost money by accident.** This is a zero-budget project, so the
 *     daily request and token budgets default to conservative numbers rather
 *     than to "unlimited".
 */

export type LlmProviderId = "groq" | "rules-only";

/** Providers that bill. Named explicitly so a typo cannot enable one. */
const PAID_PROVIDERS = [
  "anthropic",
  "openai",
  "gemini",
  "google",
  "azure",
  "bedrock",
  "mistral",
  "cohere",
];

export interface LlmConfig {
  /** Resolved provider. `rules-only` means no model is ever called. */
  provider: LlmProviderId;
  /** False when disabled by config, or when the provider cannot run. */
  enabled: boolean;

  groq: {
    apiKey: string | null;
    model: string;
    baseUrl: string;
  };

  limits: {
    /** Hard ceiling on completion tokens for a single job. */
    maxTokensPerJob: number;
    /** Requests permitted per UTC day across the whole process. */
    dailyRequestBudget: number;
    /** Tokens (prompt + completion) permitted per UTC day. */
    dailyTokenBudget: number;
    /** Minimum gap between requests, to stay under the free-tier rate. */
    minRequestIntervalMs: number;
    timeoutMs: number;
    maxAttempts: number;
    /** Descriptions longer than this are truncated before sending. */
    maxDescriptionChars: number;
  };

  /** Problems that make the configuration unusable. */
  errors: string[];
  /** Problems worth surfacing that do not disable the provider. */
  warnings: string[];
}

function intFromEnv(name: string, fallback: number, min = 0): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min) return fallback;
  return Math.floor(value);
}

function boolFromEnv(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  return !["0", "false", "no", "off"].includes(raw.trim().toLowerCase());
}

/**
 * Reads and validates configuration from the environment.
 *
 * Pure with respect to `process.env`, so tests can set variables and call it
 * again rather than reaching into module state.
 */
export function readLlmConfig(): LlmConfig {
  const errors: string[] = [];
  const warnings: string[] = [];

  const rawProvider = (process.env.LLM_PROVIDER ?? "").trim().toLowerCase();
  const enabledFlag = boolFromEnv("LLM_ENABLED", true);

  const apiKey = process.env.GROQ_API_KEY?.trim() || null;
  const model = process.env.GROQ_MODEL?.trim() || "openai/gpt-oss-20b";
  const baseUrl =
    process.env.GROQ_BASE_URL?.trim() || "https://api.groq.com/openai/v1";

  /* --- resolve the provider -------------------------------------------- */
  let provider: LlmProviderId = "rules-only";

  if (rawProvider === "" ) {
    // Unset means rules-only. A key alone must not switch anything on.
    provider = "rules-only";
    if (apiKey) {
      warnings.push(
        "GROQ_API_KEY is set but LLM_PROVIDER is not. Set LLM_PROVIDER=groq to enable it.",
      );
    }
  } else if (rawProvider === "groq") {
    provider = "groq";
  } else if (rawProvider === "rules-only" || rawProvider === "none") {
    provider = "rules-only";
  } else if (PAID_PROVIDERS.includes(rawProvider)) {
    // Refusing loudly is the point: this project has no budget for one.
    errors.push(
      `LLM_PROVIDER="${rawProvider}" is a paid provider and is not supported. Use "groq" or "rules-only".`,
    );
  } else {
    errors.push(
      `LLM_PROVIDER="${rawProvider}" is not recognised. Use "groq" or "rules-only".`,
    );
  }

  /* --- provider-specific validation ------------------------------------ */
  if (provider === "groq") {
    if (!apiKey) {
      errors.push(
        "LLM_PROVIDER=groq requires GROQ_API_KEY. Get a free key at https://console.groq.com.",
      );
    } else if (!/^gsk_[A-Za-z0-9]{20,}$/.test(apiKey)) {
      // Shape check only — never log or echo the key itself.
      warnings.push(
        "GROQ_API_KEY does not look like a Groq key (expected a gsk_ prefix). It will still be tried.",
      );
    }

    try {
      const url = new URL(baseUrl);
      if (url.protocol !== "https:") {
        errors.push("GROQ_BASE_URL must be https.");
      }
    } catch {
      errors.push(`GROQ_BASE_URL is not a valid URL: "${baseUrl}"`);
    }
  }

  const limits = {
    maxTokensPerJob: intFromEnv("LLM_MAX_TOKENS_PER_JOB", 1200, 1),
    dailyRequestBudget: intFromEnv("LLM_DAILY_REQUEST_BUDGET", 500, 0),
    dailyTokenBudget: intFromEnv("LLM_DAILY_TOKEN_BUDGET", 400_000, 0),
    minRequestIntervalMs: intFromEnv("LLM_MIN_REQUEST_INTERVAL_MS", 2_000, 0),
    timeoutMs: intFromEnv("LLM_TIMEOUT_MS", 20_000, 1_000),
    maxAttempts: intFromEnv("LLM_MAX_ATTEMPTS", 2, 1),
    maxDescriptionChars: intFromEnv("LLM_MAX_DESCRIPTION_CHARS", 12_000, 500),
  };

  if (limits.dailyRequestBudget === 0) {
    warnings.push(
      "LLM_DAILY_REQUEST_BUDGET is 0, so no model requests will be made.",
    );
  }

  const enabled =
    enabledFlag && provider === "groq" && errors.length === 0 && Boolean(apiKey);

  return {
    provider,
    enabled,
    groq: { apiKey, model, baseUrl },
    limits,
    errors,
    warnings,
  };
}

let cached: LlmConfig | null = null;

export function getLlmConfig(): LlmConfig {
  cached ??= readLlmConfig();
  return cached;
}

/** Test seam — forces the next `getLlmConfig()` to re-read the environment. */
export function resetLlmConfig(): void {
  cached = null;
}

/**
 * Startup validation.
 *
 * Logs once so a misconfiguration is visible immediately rather than being
 * discovered as "extraction coverage is oddly low" days later. Never throws:
 * a broken LLM config must not stop the app, because rules extraction is
 * fully functional without it.
 */
export function validateLlmConfigAtStartup(
  log: (message: string) => void = console.warn,
): LlmConfig {
  const config = getLlmConfig();

  for (const error of config.errors) {
    log(`[llm] configuration error: ${error}`);
  }
  for (const warning of config.warnings) {
    log(`[llm] ${warning}`);
  }

  if (config.errors.length > 0) {
    log("[llm] falling back to rules-only extraction.");
  }

  return config;
}

/** Safe to log and to return from an API — contains no secret. */
export function describeLlmConfig(config: LlmConfig = getLlmConfig()) {
  return {
    provider: config.provider,
    enabled: config.enabled,
    model: config.provider === "groq" ? config.groq.model : null,
    baseUrl: config.provider === "groq" ? config.groq.baseUrl : null,
    apiKeyConfigured: Boolean(config.groq.apiKey),
    limits: config.limits,
    errors: config.errors,
    warnings: config.warnings,
  };
}
