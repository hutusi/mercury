import { beforeEach, describe, expect, test } from "bun:test";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { rateLimitOptions } from "./rate-limit";

type Row = Record<string, unknown>;
const ORIGIN = "http://localhost:3000";

let db: Record<"user" | "session" | "account" | "verification" | "rateLimit", Row[]>;
let resetToken = "";

/** better-auth with our limiter options on an in-memory database. */
function createAuth() {
  return betterAuth({
    baseURL: ORIGIN,
    secret: "unit-test-secret-0123456789abcdef-not-real",
    database: memoryAdapter(db),
    emailAndPassword: {
      enabled: true,
      sendResetPassword: async ({ token }) => {
        resetToken = token;
      },
    },
    rateLimit: { ...rateLimitOptions, enabled: true },
  });
}

function call(auth: ReturnType<typeof createAuth>, path: string, body?: unknown) {
  return auth.handler(
    new Request(`${ORIGIN}/api/auth${path}`, {
      method: body ? "POST" : "GET",
      headers: {
        "content-type": "application/json",
        origin: ORIGIN,
        "x-forwarded-for": "192.0.2.1",
      },
      body: body ? JSON.stringify(body) : undefined,
    }),
  );
}

describe("rate limiter", () => {
  beforeEach(() => {
    db = { user: [], session: [], account: [], verification: [], rateLimit: [] };
  });

  test("two server instances share one sign-in count", async () => {
    const instances = [createAuth(), createAuth()];
    const attempt = { email: "nobody@example.com", password: "wrong-password" };
    const statuses: number[] = [];
    for (let i = 0; i < 4; i++) {
      statuses.push((await call(instances[i % 2], "/sign-in/email", attempt)).status);
    }
    expect(statuses).toEqual([401, 401, 401, 429]);
  });

  test("a reset link leaves no token behind, and the steps around it stay limited", async () => {
    const auth = createAuth();
    const user = { name: "Learner", email: "learner@example.com", password: "password123" };
    await auth.api.signUpEmail({ body: user });
    await call(auth, "/request-password-reset", { email: user.email, redirectTo: "/reset" });
    expect(resetToken).not.toBe("");

    const link = await call(auth, `/reset-password/${resetToken}?callbackURL=/reset`);
    expect(link.headers.get("location")).toContain(resetToken);
    const reset = await call(auth, "/reset-password", {
      token: resetToken,
      newPassword: "password456",
    });
    expect(reset.status).toBe(200);

    expect(db.rateLimit.map((row) => row.key)).toEqual([
      "192.0.2.1|/request-password-reset",
      "192.0.2.1|/reset-password",
    ]);
  });
});
