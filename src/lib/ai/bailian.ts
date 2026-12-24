import OpenAI from "openai";
import { z } from "zod";
import { AI_ATTEMPT_TIMEOUT_MS, AI_MAX_RETRIES } from "./budget";
import { AiUnavailableError, requestFailureReason } from "./errors";

/**
 * Bailian (Alibaba Cloud Model Studio / DashScope) transport over the
 * OpenAI-compatible endpoint. Unlike the Anthropic transport there is no
 * server-enforced output schema: the JSON Schema is embedded in the system
 * prompt, the reply is validated with zod, and one repair round-trip is
 * attempted before degrading via AiUnavailableError.
 *
 * GLM structured output (`response_format: json_object`) only works in
 * non-thinking mode, so `enable_thinking: false` is always sent — never
 * enable thinking on this path.
 */

const DEFAULT_BASE_URL = "https://dashscope.aliyuncs.com/compatible-mode/v1";

let client: OpenAI | null = null;
function getClient(): OpenAI {
  return (client ??= new OpenAI({
    apiKey: process.env.DASHSCOPE_API_KEY,
    baseURL: process.env.DASHSCOPE_BASE_URL || DEFAULT_BASE_URL,
    // Per attempt; the caller's deadline signal bounds the whole call,
    // repair round-trip included (budget.ts).
    timeout: AI_ATTEMPT_TIMEOUT_MS,
    maxRetries: AI_MAX_RETRIES,
  }));
}

type ChatMessage = OpenAI.Chat.Completions.ChatCompletionMessageParam;

async function requestOnce(
  api: OpenAI,
  model: string,
  messages: ChatMessage[],
  signal: AbortSignal | undefined,
): Promise<string> {
  let response: OpenAI.Chat.Completions.ChatCompletion;
  try {
    response = await api.chat.completions.create(
      {
        model,
        messages,
        max_tokens: 8000,
        response_format: { type: "json_object" },
        // DashScope passthrough flag; see module comment.
        enable_thinking: false,
      } as OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming,
      { signal },
    );
  } catch (error) {
    throw new AiUnavailableError("Bailian API request failed", {
      reason: requestFailureReason(error, OpenAI),
      cause: error,
    });
  }

  const choice = response.choices?.[0];
  if (!choice)
    throw new AiUnavailableError("Bailian returned no choices", { reason: "empty_reply" });
  if (choice.finish_reason === "length") {
    throw new AiUnavailableError("Response truncated at max_tokens", { reason: "truncated" });
  }
  const content = choice.message?.content;
  if (!content)
    throw new AiUnavailableError("Bailian returned empty content", { reason: "empty_reply" });
  return content;
}

/** json_object mode should forbid fences, but strip them defensively anyway. */
function stripFences(reply: string): string {
  const trimmed = reply.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/.exec(trimmed);
  return fenced ? fenced[1] : trimmed;
}

type ParseAttempt<T> = { success: true; data: T } | { success: false; problem: string };

function tryParse<Schema extends z.ZodType>(
  reply: string,
  schema: Schema,
): ParseAttempt<z.infer<Schema>> {
  let json: unknown;
  try {
    json = JSON.parse(stripFences(reply));
  } catch (error) {
    return { success: false, problem: `Reply is not valid JSON: ${String(error)}` };
  }
  const result = schema.safeParse(json);
  if (!result.success) return { success: false, problem: z.prettifyError(result.error) };
  return { success: true, data: result.data };
}

export async function bailianStructuredFeedback<Schema extends z.ZodType>(
  req: {
    model: string;
    system: string;
    userContent: string;
    schema: Schema;
    /** Overall deadline — one signal spans the first request AND the repair. */
    signal?: AbortSignal;
  },
  clientOverride?: OpenAI,
): Promise<z.infer<Schema>> {
  const api = clientOverride ?? getClient();

  const system = `${req.system}

Respond with a single JSON object only — no markdown fences, no commentary. The JSON object MUST conform to this JSON Schema:
${JSON.stringify(z.toJSONSchema(req.schema))}`;

  const messages: ChatMessage[] = [
    { role: "system", content: system },
    { role: "user", content: req.userContent },
  ];

  const first = await requestOnce(api, req.model, messages, req.signal);
  const parsed = tryParse(first, req.schema);
  if (parsed.success) return parsed.data;

  // One repair round-trip: show the model its own reply and the validation
  // problems, then re-validate. A second failure degrades.
  const repaired = await requestOnce(
    api,
    req.model,
    [
      ...messages,
      { role: "assistant", content: first },
      {
        role: "user",
        content: `Your previous reply did not conform to the required JSON Schema. Problems:
${parsed.problem}

Reply again with ONLY the corrected JSON object.`,
      },
    ],
    req.signal,
  );
  const reparsed = tryParse(repaired, req.schema);
  if (reparsed.success) return reparsed.data;
  // The diagnostics help the authoring scripts, which print this message.
  // Runtime never does: failure-log.ts records the reason only, and the API
  // handler maps the error to a generic 503.
  throw new AiUnavailableError(
    `Model output did not match the schema after repair: ${reparsed.problem}`,
    { reason: "schema_mismatch" },
  );
}

/**
 * Plain-text multi-turn chat for the tutor. Thinking stays off here too — a
 * latency/cost choice for short coaching replies, distinct from the
 * structured-output constraint above.
 */
export async function bailianPlainText(
  req: {
    model: string;
    system: string;
    messages: { role: "user" | "assistant"; content: string }[];
    /** Overall deadline for the call, retries included. */
    signal?: AbortSignal;
  },
  clientOverride?: OpenAI,
): Promise<string> {
  const api = clientOverride ?? getClient();
  let response: OpenAI.Chat.Completions.ChatCompletion;
  try {
    response = await api.chat.completions.create(
      {
        model: req.model,
        messages: [{ role: "system", content: req.system }, ...req.messages],
        max_tokens: 1024,
        enable_thinking: false,
      } as OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming,
      { signal: req.signal },
    );
  } catch (error) {
    throw new AiUnavailableError("Bailian API request failed", {
      reason: requestFailureReason(error, OpenAI),
      cause: error,
    });
  }

  const content = response.choices?.[0]?.message?.content?.trim();
  if (!content)
    throw new AiUnavailableError("Bailian returned empty content", { reason: "empty_reply" });
  return content;
}
