/**
 * Why an AI call produced nothing. `unconfigured` is the supported keyless
 * path; every other reason means a configured provider let us down, which is
 * worth a log line and, for the learner, another try.
 */
export type AiFailureReason =
  | "unconfigured"
  /** Our own overall budget ran out (budget.ts), retries included. */
  | "deadline"
  /** One provider attempt outlived its per-attempt timeout. */
  | "timeout"
  /** No HTTP response at all: DNS, TLS, reset, unreachable. */
  | "connection"
  /** The provider answered with an error status. */
  | "http_error"
  | "refusal"
  | "truncated"
  | "empty_reply"
  | "schema_mismatch";

/** Thrown when AI feedback cannot be produced; callers degrade to self-assessment. */
export class AiUnavailableError extends Error {
  readonly reason: AiFailureReason;

  constructor(message: string, options: { reason: AiFailureReason; cause?: unknown }) {
    super(message, "cause" in options ? { cause: options.cause } : undefined);
    this.name = "AiUnavailableError";
    this.reason = options.reason;
  }
}

/** The one way to report a missing key, shared by the facade and the services. */
export function aiUnconfiguredError(): AiUnavailableError {
  return new AiUnavailableError("No AI provider is configured", { reason: "unconfigured" });
}

type ErrorClass = abstract new (...args: never[]) => Error;

/**
 * Sort a failed SDK request into a reason. The Anthropic and OpenAI SDKs
 * export the same error hierarchy as separate classes, so the transport passes
 * its own. Checked with instanceof, never by name: production builds minify
 * class names.
 */
export function requestFailureReason(
  error: unknown,
  sdk: {
    APIUserAbortError: ErrorClass;
    APIConnectionTimeoutError: ErrorClass;
    APIConnectionError: ErrorClass;
    APIError: ErrorClass;
  },
): AiFailureReason {
  // Most specific first: all of these extend APIError.
  if (error instanceof sdk.APIUserAbortError) return "deadline";
  if (error instanceof sdk.APIConnectionTimeoutError) return "timeout";
  if (error instanceof sdk.APIConnectionError) return "connection";
  if (error instanceof sdk.APIError) return "http_error";
  // No request error at all: the SDK got a reply it couldn't make sense of.
  return "schema_mismatch";
}
