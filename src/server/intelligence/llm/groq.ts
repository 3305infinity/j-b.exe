import {
  parseRateLimitHeaders,
  parseRetryAfterMs,
  type TokenUsage,
} from "@/server/intelligence/llm/budget";
import { getLlmConfig, type LlmConfig } from "@/server/intelligence/llm/config";
import type {
  LlmCompletion,
  LlmProvider,
  LlmRequest,
} from "@/server/intelligence/llm/provider";

/**
 * Groq, over its OpenAI-compatible chat-completions endpoint.
 *
 * Implemented with plain `fetch` rather than the OpenAI SDK: this is one POST
 * and one JSON parse, and pulling in an SDK named after a paid provider would
 * both bloat the bundle and muddy the "no paid dependencies" rule this phase
 * is built around.
 *
 * Errors are typed so the caller can distinguish "back off and retry" from
 * "this will never work" — retrying a 401 forever would burn quota for
 * nothing.
 */

export class GroqAuthError extends Error {
  readonly retryable = false;
  constructor(message: string) {
    super(message);
    this.name = "GroqAuthError";
  }
}

export class GroqRateLimitError extends Error {
  readonly retryable = true;
  constructor(
    message: string,
    readonly retryAfterMs: number | null,
  ) {
    super(message);
    this.name = "GroqRateLimitError";
  }
}

export class GroqServerError extends Error {
  readonly retryable = true;
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "GroqServerError";
  }
}

export class GroqRequestError extends Error {
  readonly retryable = false;
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "GroqRequestError";
  }
}

interface ChatCompletionResponse {
  id?: string;
  model?: string;
  choices?: {
    message?: { content?: string | null };
    finish_reason?: string;
  }[];
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
  error?: { message?: string; type?: string };
}

const EMPTY_USAGE: TokenUsage = {
  promptTokens: 0,
  completionTokens: 0,
  totalTokens: 0,
};

export class GroqProvider implements LlmProvider {
  readonly id = "groq";

  constructor(
    private readonly config: LlmConfig = getLlmConfig(),
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  get available(): boolean {
    return this.config.enabled && Boolean(this.config.groq.apiKey);
  }

  get model(): string {
    return this.config.groq.model;
  }

  async complete(request: LlmRequest): Promise<string> {
    return (await this.completeDetailed(request)).text;
  }

  async completeDetailed(request: LlmRequest): Promise<LlmCompletion> {
    const { apiKey, model, baseUrl } = this.config.groq;

    if (!apiKey) {
      throw new GroqAuthError("GROQ_API_KEY is not configured");
    }

    const started = Date.now();

    const response = await this.fetchImpl(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: request.system },
          { role: "user", content: request.user },
        ],
        // Deterministic extraction: this is a parsing task, not a creative
        // one, and a stable answer makes the content-hash cache meaningful.
        temperature: 0,
        max_tokens: Math.min(
          request.maxTokens ?? this.config.limits.maxTokensPerJob,
          this.config.limits.maxTokensPerJob,
        ),
        // Structured output. Groq honours this on OpenAI-compatible models;
        // the response is still validated, because a declared format is a
        // promise about shape, not about truth.
        response_format: { type: "json_object" },
      }),
      signal: request.signal,
    });

    const rateLimits = parseRateLimitHeaders(response.headers);

    if (!response.ok) {
      const retryAfterMs = parseRetryAfterMs(response.headers);
      const body = await response.text().catch(() => "");
      const detail = body.slice(0, 300);

      if (response.status === 401 || response.status === 403) {
        throw new GroqAuthError(
          `Groq rejected the API key (HTTP ${response.status}). ${detail}`,
        );
      }
      if (response.status === 429) {
        throw new GroqRateLimitError(
          `Groq rate limit reached. ${detail}`,
          retryAfterMs,
        );
      }
      if (response.status >= 500) {
        throw new GroqServerError(
          `Groq server error (HTTP ${response.status}). ${detail}`,
          response.status,
        );
      }
      throw new GroqRequestError(
        `Groq rejected the request (HTTP ${response.status}). ${detail}`,
        response.status,
      );
    }

    const json = (await response.json()) as ChatCompletionResponse;

    if (json.error) {
      throw new GroqRequestError(
        `Groq returned an error: ${json.error.message ?? "unknown"}`,
        200,
      );
    }

    const text = json.choices?.[0]?.message?.content ?? "";
    const finishReason = json.choices?.[0]?.finish_reason;

    const usage: TokenUsage = {
      promptTokens: json.usage?.prompt_tokens ?? 0,
      completionTokens: json.usage?.completion_tokens ?? 0,
      totalTokens:
        json.usage?.total_tokens ??
        (json.usage?.prompt_tokens ?? 0) + (json.usage?.completion_tokens ?? 0),
    };

    if (!text) {
      throw new GroqRequestError(
        `Groq returned no content (finish_reason: ${finishReason ?? "unknown"})`,
        200,
      );
    }

    return {
      text,
      usage,
      model: json.model ?? model,
      latencyMs: Date.now() - started,
      // A truncated completion is almost certainly invalid JSON; surfacing it
      // lets the caller treat it as malformed rather than as a model opinion.
      truncated: finishReason === "length",
      rateLimits,
    };
  }

  /** Lists models the key can reach. Used by `verify:groq`. */
  async listModels(): Promise<string[]> {
    const { apiKey, baseUrl } = this.config.groq;
    if (!apiKey) throw new GroqAuthError("GROQ_API_KEY is not configured");

    const response = await this.fetchImpl(`${baseUrl}/models`, {
      headers: { authorization: `Bearer ${apiKey}` },
    });

    if (response.status === 401 || response.status === 403) {
      throw new GroqAuthError(
        `Groq rejected the API key (HTTP ${response.status})`,
      );
    }
    if (!response.ok) {
      throw new GroqServerError(
        `Could not list models (HTTP ${response.status})`,
        response.status,
      );
    }

    const json = (await response.json()) as { data?: { id?: string }[] };
    return (json.data ?? [])
      .map((m) => m.id)
      .filter((id): id is string => Boolean(id))
      .sort();
  }
}

export { EMPTY_USAGE };
