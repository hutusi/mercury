import type { AiProvider } from "./provider";
import { AiUnavailableError } from "./errors";

export type AiCall = "writing" | "speaking" | "tutor" | "book_tutor" | "draft";

export interface AiFailureFields {
  call: AiCall;
  provider: AiProvider;
  model: string;
  elapsedMs: number;
  reason: string;
  /** HTTP status, when the provider answered at all. */
  status?: number;
  /** Provider error code, or the socket-level one (ENOTFOUND, ECONNRESET…). */
  code?: string;
  /** Provider request id, for a support ticket. */
  requestId?: string;
}

function field(value: unknown, key: string): unknown {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)[key]
    : undefined;
}

/** Codes are short identifiers; anything longer or with spaces is prose. */
function asCode(value: unknown): string | undefined {
  return typeof value === "string" && /^[\w.-]{1,64}$/.test(value) ? value : undefined;
}

/**
 * The loggable facts of a failed call. A whitelist, not a redaction: error
 * messages are left out entirely because they can quote the learner's text —
 * a JSON parse error embeds the reply, a schema diagnostic its values, and a
 * provider's 400 the request.
 */
export function describeAiFailure(
  error: unknown,
  call: Pick<AiFailureFields, "call" | "provider" | "model" | "elapsedMs">,
): AiFailureFields {
  const fields: AiFailureFields = {
    ...call,
    reason: error instanceof AiUnavailableError ? error.reason : "unexpected",
  };

  // The interesting facts sit at different depths: status and request id on
  // the SDK error, the socket code on the fetch error underneath it.
  let link = field(error, "cause");
  for (let depth = 0; link !== undefined && depth < 5; depth++) {
    const status = field(link, "status");
    if (fields.status === undefined && typeof status === "number") fields.status = status;
    // The Anthropic SDK has no `code`: its specific one is `errorCode`, and
    // `type` is only the broad class.
    fields.code ??=
      asCode(field(link, "code")) ??
      asCode(field(link, "errorCode")) ??
      asCode(field(link, "type"));
    fields.requestId ??= asCode(field(link, "requestID"));
    link = field(link, "cause");
  }
  return fields;
}

/**
 * One line per failed provider call. The callers turn a failure into a
 * friendly fallback, so without this an outage leaves no trace anywhere.
 */
export function logAiFailure(
  error: unknown,
  call: Pick<AiFailureFields, "call" | "provider" | "model" | "elapsedMs">,
): void {
  console.error("[ai] call failed", JSON.stringify(describeAiFailure(error, call)));
}
