import { describe, expect, test } from "bun:test";
import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { anthropicPlainText, anthropicStructuredFeedback } from "./anthropic";
import { AiUnavailableError } from "./errors";

type SentBody = {
  model: string;
  max_tokens: number;
  system: string;
  messages: { role: string; content: string }[];
  output_config?: { effort?: string; format?: { type: string } };
} & Record<string, unknown>;

/** Anthropic client wired to an in-memory fetch: no network, no retries. */
function fakeClient(reply: () => Response): { api: Anthropic; sent: SentBody[] } {
  const sent: SentBody[] = [];
  const api = new Anthropic({
    apiKey: "test-key",
    maxRetries: 0,
    fetch: async (_url, init) => {
      sent.push(JSON.parse(String(init?.body)) as SentBody);
      return reply();
    },
  });
  return { api, sent };
}

function message(content: unknown[], stopReason = "end_turn"): Response {
  return Response.json({
    id: "msg_test",
    type: "message",
    role: "assistant",
    model: "claude-sonnet-5",
    content,
    stop_reason: stopReason,
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 10 },
  });
}

const THINKING = { type: "thinking", thinking: "", signature: "sig" };
const text = (value: string) => ({ type: "text", text: value });

function chat(api: Anthropic) {
  return anthropicPlainText(
    {
      model: "claude-sonnet-5",
      system: "You are a coach.",
      messages: [{ role: "user", content: "Hi" }],
      signal: AbortSignal.timeout(5_000),
    },
    api,
  );
}

function grade(api: Anthropic) {
  return anthropicStructuredFeedback(
    {
      model: "claude-sonnet-5",
      system: "You are an examiner.",
      userContent: "Grade this",
      schema: z.object({ score: z.number() }),
      signal: AbortSignal.timeout(5_000),
    },
    api,
  );
}

async function failure(
  api: Anthropic,
  call: (api: Anthropic) => Promise<unknown> = chat,
): Promise<AiUnavailableError> {
  try {
    await call(api);
  } catch (error) {
    expect(error).toBeInstanceOf(AiUnavailableError);
    return error as AiUnavailableError;
  }
  throw new Error("expected the call to fail");
}

describe("anthropicStructuredFeedback", () => {
  test("asks for the schema and returns the parsed reply", async () => {
    const { api, sent } = fakeClient(() => message([THINKING, text('{"score":7}')]));
    expect(await grade(api)).toEqual({ score: 7 });
    expect(sent[0].output_config).toMatchObject({ format: { type: "json_schema" } });
  });

  test("tells a reply that was cut off from one with the wrong shape", async () => {
    const cutOff = fakeClient(() => message([text('{"score":')], "max_tokens"));
    expect((await failure(cutOff.api, grade)).reason).toBe("truncated");
    const wrongShape = fakeClient(() => message([text('{"score":"high"}')]));
    expect((await failure(wrongShape.api, grade)).reason).toBe("schema_mismatch");
    const silent = fakeClient(() => message([THINKING]));
    expect((await failure(silent.api, grade)).reason).toBe("empty_reply");
  });
});

describe("anthropicPlainText", () => {
  test("leaves room for thinking and keeps it short", async () => {
    const { api, sent } = fakeClient(() => message([THINKING, text(" 你好！ ")]));
    expect(await chat(api)).toBe("你好！");

    expect(sent).toHaveLength(1);
    // The cap covers thinking and the reply; 1024 could be spent on the former.
    expect(sent[0].max_tokens).toBeGreaterThanOrEqual(4096);
    expect(sent[0].output_config).toEqual({ effort: "low" });
    // API version 2026-10-21 rejects sampling parameters on every model.
    for (const param of ["temperature", "top_p", "top_k"]) {
      expect(sent[0]).not.toHaveProperty(param);
    }
  });

  test("a clipped reply is still a reply", async () => {
    const { api } = fakeClient(() => message([text("Try this: ")], "max_tokens"));
    expect(await chat(api)).toBe("Try this:");
  });

  test("thinking with no text left is a failure, not an empty bubble", async () => {
    const { api } = fakeClient(() => message([THINKING], "max_tokens"));
    expect((await failure(api)).reason).toBe("empty_reply");
  });

  test("a refusal and an API error keep their own reasons", async () => {
    const refused = fakeClient(() => message([], "refusal"));
    expect((await failure(refused.api)).reason).toBe("refusal");
    const overloaded = fakeClient(() =>
      Response.json(
        { type: "error", error: { type: "overloaded_error", message: "Overloaded" } },
        { status: 529 },
      ),
    );
    expect((await failure(overloaded.api)).reason).toBe("http_error");
  });
});
