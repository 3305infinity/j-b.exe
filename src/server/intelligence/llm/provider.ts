import type { TokenUsage } from "@/server/intelligence/llm/budget";
import { getLlmConfig } from "@/server/intelligence/llm/config";
// groq.ts imports only *types* from this module, so the cycle is erased at
// compile time and a static import is safe.
import { GroqProvider } from "@/server/intelligence/llm/groq";

/**
 * LLM provider port.
 *
 * The intelligence layer must work with no provider at all, so this is a
 * narrow interface with a null implementation as the default. Nothing in the
 * pipeline awaits a model without a timeout, and nothing fails because one
 * was unavailable — a missing provider simply means fewer gaps get filled.
 *
 * Only two providers exist: `groq` (free tier) and `rules-only`. There is no
 * paid provider in the codebase at all, which is a stronger guarantee than a
 * configuration flag: a typo cannot enable billing for something that is not
 * implemented.
 */

export interface LlmRequest {
  system: string;
  user: string;
  /** Hard ceiling; the caller also applies its own timeout. */
  maxTokens?: number;
  signal?: AbortSignal;
}

/** A completion plus what it cost, when the provider reports it. */
export interface LlmCompletion {
  text: string;
  usage?: TokenUsage;
  model?: string;
  latencyMs?: number;
  /** True when the model hit the token ceiling mid-answer. */
  truncated?: boolean;
  rateLimits?: Record<string, string | null>;
}

export interface LlmProvider {
  readonly id: string;
  readonly available: boolean;
  complete(request: LlmRequest): Promise<string>;
  /**
   * Optional richer form. Implemented by real providers so usage can be
   * metered; stubs in tests may implement `complete` alone.
   */
  completeDetailed?(request: LlmRequest): Promise<LlmCompletion>;
}

/** Used when no provider is configured. Always reports unavailable. */
export class NullLlmProvider implements LlmProvider {
  readonly id = "rules-only";
  readonly available = false;

  async complete(): Promise<string> {
    throw new Error("No LLM provider configured");
  }
}

let cached: LlmProvider | null = null;

/**
 * Resolves the configured provider.
 *
 * Returns the null provider for any configuration that is disabled, invalid
 * or unset — never something that bills.
 */
export function getLlmProvider(): LlmProvider {
  if (cached) return cached;

  const config = getLlmConfig();

  if (config.provider === "groq" && config.enabled) {
    cached = new GroqProvider(config);
    return cached;
  }

  cached = new NullLlmProvider();
  return cached;
}

/** Test seam. */
export function setLlmProvider(provider: LlmProvider | null): void {
  cached = provider;
}

export function isLlmConfigured(): boolean {
  return getLlmProvider().available;
}

/** Normalises a completion from either provider shape. */
export async function completeWithUsage(
  provider: LlmProvider,
  request: LlmRequest,
): Promise<LlmCompletion> {
  if (provider.completeDetailed) {
    return provider.completeDetailed(request);
  }
  return { text: await provider.complete(request) };
}
