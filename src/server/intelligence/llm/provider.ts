/**
 * LLM provider port.
 *
 * The intelligence layer must work with no provider at all, so this is a
 * narrow interface with a null implementation as the default. Nothing in the
 * pipeline awaits an LLM without a timeout, and nothing fails because one was
 * unavailable — a missing provider simply means fewer gaps get filled.
 */

export interface LlmRequest {
  system: string;
  user: string;
  /** Hard ceiling; the caller also applies its own timeout. */
  maxTokens?: number;
  signal?: AbortSignal;
}

export interface LlmProvider {
  readonly id: string;
  readonly available: boolean;
  complete(request: LlmRequest): Promise<string>;
}

/** Used when no provider is configured. Always reports unavailable. */
export class NullLlmProvider implements LlmProvider {
  readonly id = "none";
  readonly available = false;

  async complete(): Promise<string> {
    throw new Error("No LLM provider configured");
  }
}

/**
 * Anthropic Messages API over plain fetch.
 *
 * Deliberately not using the SDK: this is one POST, and avoiding the
 * dependency keeps the server bundle small and the failure modes obvious.
 */
export class AnthropicProvider implements LlmProvider {
  readonly id = "anthropic";

  constructor(
    private readonly apiKey: string,
    private readonly model = process.env.ANTHROPIC_MODEL ??
      "claude-sonnet-5-5",
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  get available(): boolean {
    return Boolean(this.apiKey);
  }

  async complete(request: LlmRequest): Promise<string> {
    const response = await this.fetchImpl("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": this.apiKey,
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: this.model,
        max_tokens: request.maxTokens ?? 1500,
        system: request.system,
        messages: [{ role: "user", content: request.user }],
      }),
      signal: request.signal,
    });

    if (!response.ok) {
      const body = await response.text().catch(() => "");
      throw new Error(
        `Anthropic API returned ${response.status}: ${body.slice(0, 200)}`,
      );
    }

    const json = (await response.json()) as {
      content?: { type: string; text?: string }[];
    };

    const text = (json.content ?? [])
      .filter((block) => block.type === "text")
      .map((block) => block.text ?? "")
      .join("");

    if (!text) throw new Error("Anthropic API returned no text content");
    return text;
  }
}

let cached: LlmProvider | null = null;

export function getLlmProvider(): LlmProvider {
  if (cached) return cached;

  const key = process.env.ANTHROPIC_API_KEY;
  cached = key ? new AnthropicProvider(key) : new NullLlmProvider();
  return cached;
}

/** Test seam. */
export function setLlmProvider(provider: LlmProvider | null): void {
  cached = provider;
}

export function isLlmConfigured(): boolean {
  return getLlmProvider().available;
}
