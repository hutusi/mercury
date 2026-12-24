import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { z } from "zod";
import { AI_ATTEMPT_TIMEOUT_MS, AI_MAX_RETRIES } from "./budget";
import { AiUnavailableError, requestFailureReason } from "./errors";

/**
 * Anthropic transport: structured output enforced server-side via
 * `zodOutputFormat`, so the reply is schema-valid or the request fails — no
 * client-side repair loop needed.
 */

let client: Anthropic | null = null;
function getClient(): Anthropic {
  // TS SDK timeout is in milliseconds; the caller's deadline signal bounds
  // the whole retry chain (budget.ts).
  return (client ??= new Anthropic({ timeout: AI_ATTEMPT_TIMEOUT_MS, maxRetries: AI_MAX_RETRIES }));
}

export async function anthropicStructuredFeedback<Schema extends z.ZodType>(
  req: {
    model: string;
    system: string;
    userContent: string;
    schema: Schema;
    /** Overall deadline for the call, retries included. */
    signal: AbortSignal;
  },
  clientOverride?: Anthropic,
): Promise<z.infer<Schema>> {
  const api = clientOverride ?? getClient();
  const format = zodOutputFormat(req.schema);
  let response;
  try {
    // Sonnet 5: no temperature/top_p/top_k; adaptive thinking is the default.
    // Not messages.parse(): it parses before we can read stop_reason, so a
    // reply cut off mid-JSON would look like a schema mismatch.
    response = await api.messages.create(
      {
        model: req.model,
        max_tokens: 16000,
        system: req.system,
        messages: [{ role: "user", content: req.userContent }],
        output_config: { format },
      },
      { signal: req.signal },
    );
  } catch (error) {
    throw new AiUnavailableError("Claude API request failed", {
      reason: requestFailureReason(error, Anthropic),
      cause: error,
    });
  }

  if (response.stop_reason === "refusal") {
    throw new AiUnavailableError("Model refused the request", { reason: "refusal" });
  }
  if (response.stop_reason === "max_tokens") {
    throw new AiUnavailableError("Response truncated at max_tokens", { reason: "truncated" });
  }
  const text = textOf(response);
  if (!text) throw new AiUnavailableError("Model returned no text", { reason: "empty_reply" });
  try {
    return format.parse(text);
  } catch (error) {
    throw new AiUnavailableError("Model output did not match the schema", {
      reason: "schema_mismatch",
      cause: error,
    });
  }
}

/** The reply's text, without the thinking blocks around it. */
function textOf(response: Anthropic.Message): string {
  return response.content
    .filter((block) => block.type === "text")
    .map((block) => block.text)
    .join("")
    .trim();
}

/**
 * Room for thinking plus the reply: `max_tokens` covers both, and Claude
 * thinks by default. The prompt asks for 2–6 sentences, so this is a ceiling
 * against a clipped or empty reply, not a target.
 */
const CHAT_MAX_TOKENS = 4096;

/** Plain-text multi-turn chat for the tutor (no structured output). */
export async function anthropicPlainText(
  req: {
    model: string;
    system: string;
    messages: { role: "user" | "assistant"; content: string }[];
    /** Overall deadline for the call, retries included. */
    signal: AbortSignal;
  },
  clientOverride?: Anthropic,
): Promise<string> {
  const api = clientOverride ?? getClient();
  let response;
  try {
    // Sonnet 5: no temperature/top_p/top_k; adaptive thinking is the default.
    // Low effort, because a short coaching reply gains little from long
    // thinking and the learner is watching a typing indicator.
    response = await api.messages.create(
      {
        model: req.model,
        max_tokens: CHAT_MAX_TOKENS,
        output_config: { effort: "low" },
        system: req.system,
        messages: req.messages,
      },
      { signal: req.signal },
    );
  } catch (error) {
    throw new AiUnavailableError("Claude API request failed", {
      reason: requestFailureReason(error, Anthropic),
      cause: error,
    });
  }

  if (response.stop_reason === "refusal") {
    throw new AiUnavailableError("Model refused the request", { reason: "refusal" });
  }
  // max_tokens truncation is tolerated here: a clipped chat reply beats a 503.
  const text = textOf(response);
  if (!text) throw new AiUnavailableError("Model returned no text", { reason: "empty_reply" });
  return text;
}
