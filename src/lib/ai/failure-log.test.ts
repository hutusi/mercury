import { describe, expect, spyOn, test } from "bun:test";
import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import { z } from "zod";
import { anthropicPlainText } from "./anthropic";
import { bailianStructuredFeedback } from "./bailian";
import { AiUnavailableError, aiUnconfiguredError } from "./errors";
import { describeAiFailure, logAiFailure } from "./failure-log";

const CALL = { call: "writing", provider: "bailian", model: "glm-5.2", elapsedMs: 1200 } as const;
const LEARNER_TEXT = "My secret essay about my boss";

/** Drive the real transport against a scripted fetch and keep what it throws. */
async function failWith(
  fetch: (url: unknown, init?: RequestInit) => Promise<Response>,
  options: { timeout?: number; signal?: AbortSignal } = {},
): Promise<unknown> {
  const api = new OpenAI({
    apiKey: "test-key",
    baseURL: "http://bailian.test/v1",
    maxRetries: 0,
    timeout: options.timeout,
    fetch: fetch as typeof globalThis.fetch,
  });
  try {
    await bailianStructuredFeedback(
      {
        model: "glm-5.2",
        system: "You are a grader.",
        userContent: LEARNER_TEXT,
        schema: z.object({ score: z.number() }),
        signal: options.signal,
      },
      api,
    );
  } catch (error) {
    return error;
  }
  throw new Error("expected the call to fail");
}

function reply(content: string): Response {
  return Response.json({
    id: "chatcmpl-test",
    object: "chat.completion",
    created: 0,
    model: "glm-5.2",
    choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
  });
}

/** A fetch that only ever ends by being aborted. */
const hang = (_url: unknown, init?: RequestInit) =>
  new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () =>
      reject(new DOMException("The operation was aborted.", "AbortError")),
    );
  });

describe("describeAiFailure", () => {
  test("an unreachable endpoint reports the socket code", async () => {
    const error = await failWith(async () => {
      throw Object.assign(new TypeError("fetch failed"), {
        cause: Object.assign(new Error("getaddrinfo ENOTFOUND bailian.test"), {
          code: "ENOTFOUND",
        }),
      });
    });
    expect(describeAiFailure(error, CALL)).toMatchObject({
      ...CALL,
      reason: "connection",
      code: "ENOTFOUND",
    });
  });

  test("a rejected key reports the status and request id", async () => {
    const error = await failWith(async () =>
      Response.json(
        { error: { message: "Incorrect API key provided", code: "invalid_api_key" } },
        { status: 401, headers: { "x-request-id": "req-123" } },
      ),
    );
    expect(describeAiFailure(error, CALL)).toEqual({
      ...CALL,
      reason: "http_error",
      status: 401,
      code: "invalid_api_key",
      requestId: "req-123",
    });
  });

  test("a Claude error reports its specific code, or else its type", async () => {
    const claudeError = async (error: Record<string, unknown>) => {
      const api = new Anthropic({
        apiKey: "test-key",
        maxRetries: 0,
        fetch: async () => Response.json({ type: "error", error }, { status: 400 }),
      });
      const req = {
        model: "claude-sonnet-5",
        system: "You are a coach.",
        messages: [{ role: "user" as const, content: LEARNER_TEXT }],
        signal: AbortSignal.timeout(5_000),
      };
      return anthropicPlainText(req, api).catch((e: unknown) => describeAiFailure(e, CALL));
    };
    const type = "invalid_request_error";
    expect(
      await claudeError({
        type,
        message: "Spend limit reached",
        details: { error_code: "enforced_spend_limit_reached" },
      }),
    ).toMatchObject({ reason: "http_error", status: 400, code: "enforced_spend_limit_reached" });
    expect(await claudeError({ type, message: "Bad request" })).toMatchObject({ code: type });
  });

  test("tells one slow attempt from the whole budget running out", async () => {
    const slow = await failWith(hang, { timeout: 20 });
    expect(describeAiFailure(slow, CALL).reason).toBe("timeout");
    const spent = await failWith(hang, { signal: AbortSignal.timeout(20) });
    expect(describeAiFailure(spent, CALL).reason).toBe("deadline");
  });

  test("an error from outside the transports is marked unexpected", () => {
    expect(describeAiFailure(new Error("boom"), CALL).reason).toBe("unexpected");
  });

  test("the missing-key error carries its own reason", () => {
    expect(aiUnconfiguredError().reason).toBe("unconfigured");
  });
});

describe("logAiFailure", () => {
  test("writes one line that never quotes the learner", async () => {
    const failures = [
      // A reply that is not JSON, then one that breaks the schema: both
      // diagnostics embed the reply, which quotes the learner.
      await failWith(async () => reply(LEARNER_TEXT)),
      await failWith(async () => reply(JSON.stringify({ [LEARNER_TEXT]: LEARNER_TEXT }))),
      // A provider that echoes the request in its error, code included.
      await failWith(async () =>
        Response.json({ error: { message: LEARNER_TEXT, code: LEARNER_TEXT } }, { status: 400 }),
      ),
      new AiUnavailableError(LEARNER_TEXT, {
        reason: "http_error",
        cause: new Error(LEARNER_TEXT),
      }),
    ];
    const spy = spyOn(console, "error").mockImplementation(() => {});
    try {
      for (const error of failures) logAiFailure(error, CALL);
      expect(spy).toHaveBeenCalledTimes(failures.length);
      for (const args of spy.mock.calls) {
        const line = args.join(" ");
        expect(line).toStartWith("[ai] call failed {");
        expect(line).not.toContain("\n");
        expect(line).not.toContain("secret");
      }
    } finally {
      spy.mockRestore();
    }
  });
});
