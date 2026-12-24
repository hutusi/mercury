import type { z } from "zod";
import type { SpeakingPartType, WritingTaskType } from "../../content/types";
import { anthropicPlainText, anthropicStructuredFeedback } from "./anthropic";
import { bailianPlainText, bailianStructuredFeedback } from "./bailian";
import { AI_AUTHORING_BUDGET_MS, AI_CALL_BUDGET_MS } from "./budget";
import { aiUnconfiguredError } from "./errors";
import { logAiFailure, type AiCall } from "./failure-log";
import { modelForProvider, resolveAiProvider, type AiProvider } from "./provider";
import {
  bookTutorSystemPrompt,
  speakingSystemPrompt,
  tutorSystemPrompt,
  writingSystemPrompt,
} from "./prompts";
import { sanitizeUntrusted } from "./sanitize";
import {
  SpeakingFeedbackSchema,
  WritingFeedbackSchema,
  type SpeakingFeedback,
  type WritingFeedback,
} from "./schemas";

/**
 * Stable AI facade. Callers (services, pages, API routes) only see
 * isAiEnabled/activeAiModel/getWritingFeedback/getSpeakingFeedback and
 * AiUnavailableError; the provider transports live in anthropic.ts and
 * bailian.ts, selected by provider.ts. Every transport failure surfaces as
 * AiUnavailableError so the self-assessment degradation contract holds
 * regardless of provider — and is logged here, once, because every caller
 * goes on to swallow it.
 */

export { aiUnconfiguredError, AiUnavailableError } from "./errors";

export function isAiEnabled(): boolean {
  return resolveAiProvider() !== null;
}

/** Model id persisted with AI-scored submissions; null when AI is disabled. */
export function activeAiModel(): string | null {
  const provider = resolveAiProvider();
  return provider ? modelForProvider(provider) : null;
}

/** Run one provider call; a failure is logged, then rethrown for the caller. */
async function callProvider<T>(
  call: AiCall,
  run: (provider: AiProvider, model: string) => Promise<T>,
): Promise<T> {
  const provider = resolveAiProvider();
  if (!provider) throw aiUnconfiguredError();
  const model = modelForProvider(provider);
  const startedAt = Date.now();
  try {
    return await run(provider, model);
  } catch (error) {
    logAiFailure(error, { call, provider, model, elapsedMs: Date.now() - startedAt });
    throw error;
  }
}

async function requestStructuredFeedback<Schema extends z.ZodType>(
  call: AiCall,
  system: string,
  userContent: string,
  schema: Schema,
  budgetMs: number = AI_CALL_BUDGET_MS,
): Promise<z.infer<Schema>> {
  return callProvider(call, (provider, model) => {
    const req = { model, system, userContent, schema, signal: AbortSignal.timeout(budgetMs) };
    return provider === "anthropic"
      ? anthropicStructuredFeedback(req)
      : bailianStructuredFeedback(req);
  });
}

/**
 * Tooling-grade structured call for authoring-time scripts (e.g.
 * scripts/generate-book-questions.ts): same provider resolution, transports,
 * schema enforcement, and AiUnavailableError as the graders, but with a
 * caller-supplied prompt. Runtime app code must not use this — feature calls
 * get a dedicated wrapper with a reviewed prompt (and for books, ADR 0024
 * forbids runtime generation outright).
 */
export async function getStructuredDraft<Schema extends z.ZodType>(req: {
  system: string;
  userContent: string;
  schema: Schema;
}): Promise<z.infer<Schema>> {
  return requestStructuredFeedback(
    "draft",
    req.system,
    req.userContent,
    req.schema,
    AI_AUTHORING_BUDGET_MS,
  );
}

/**
 * Server-composed learner context (formatLearnerContext output) becomes the
 * <learner_profile> block; memo strings inside were sanitized at compose time.
 */
function learnerProfileBlock(learnerContext: string | undefined): string {
  return learnerContext ? `<learner_profile>\n${learnerContext}\n</learner_profile>\n\n` : "";
}

export async function getWritingFeedback(req: {
  taskType: WritingTaskType;
  promptEn: string;
  userText: string;
  wordCount: number;
  learnerContext?: string;
}): Promise<WritingFeedback> {
  const userContent = `${learnerProfileBlock(req.learnerContext)}<task>
${req.promptEn}
</task>

<learner_response word_count="${req.wordCount}">
${sanitizeUntrusted(req.userText)}
</learner_response>

Grade the learner's response to the task above and produce the structured feedback.`;
  return requestStructuredFeedback(
    "writing",
    writingSystemPrompt(req.taskType),
    userContent,
    WritingFeedbackSchema,
  );
}

export async function getSpeakingFeedback(req: {
  partType: SpeakingPartType;
  promptEn: string;
  transcript: string;
  durationSeconds: number;
  learnerContext?: string;
}): Promise<SpeakingFeedback> {
  const userContent = `${learnerProfileBlock(req.learnerContext)}<task>
${req.promptEn}
</task>

<transcript duration_seconds="${req.durationSeconds}">
${sanitizeUntrusted(req.transcript)}
</transcript>

Evaluate the learner's spoken answer (transcribed above) and produce the structured feedback.`;
  return requestStructuredFeedback(
    "speaking",
    speakingSystemPrompt(req.partType),
    userContent,
    SpeakingFeedbackSchema,
  );
}

/**
 * Shared plain-text chat dispatch: provider selection and user-turn
 * sanitization live here so both tutor surfaces cannot drift apart.
 */
async function plainTextChat(
  call: AiCall,
  system: string,
  messages: { role: "user" | "assistant"; content: string }[],
): Promise<string> {
  return callProvider(call, (provider, model) => {
    const chatReq = {
      model,
      signal: AbortSignal.timeout(AI_CALL_BUDGET_MS),
      system,
      messages: messages.map((m) =>
        m.role === "user" ? { ...m, content: sanitizeUntrusted(m.content) } : m,
      ),
    };
    return provider === "anthropic" ? anthropicPlainText(chatReq) : bailianPlainText(chatReq);
  });
}

/**
 * One tutor-chat reply (plain text, both providers). User turns are untrusted
 * and sanitized at dispatch; the system prompt carries the learner profile.
 */
export async function getTutorReply(req: {
  learnerContext: string | null;
  messages: { role: "user" | "assistant"; content: string }[];
}): Promise<string> {
  return plainTextChat("tutor", tutorSystemPrompt(req.learnerContext), req.messages);
}

/**
 * One book-tutor-chat reply (ADR 0030; plain text, both providers).
 * bookContext is the buildBookChatContext block — assembled server-side from
 * whitelisted chapter data, so quiz answers are structurally absent from the
 * prompt, and it rides the system prompt for provider prompt caching.
 */
export async function getBookTutorReply(req: {
  bookContext: string;
  learnerContext: string | null;
  messages: { role: "user" | "assistant"; content: string }[];
}): Promise<string> {
  return plainTextChat(
    "book_tutor",
    bookTutorSystemPrompt(req.bookContext, req.learnerContext),
    req.messages,
  );
}
