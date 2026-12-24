import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { dictionaries } from "../i18n/dictionaries";
import { authErrorText } from "./error-text";

const { zh, en } = dictionaries;

describe("authErrorText", () => {
  test("translates the errors a learner can cause", () => {
    expect(authErrorText({ status: 401, code: "INVALID_EMAIL_OR_PASSWORD" }, zh)).toBe(
      zh.auth.invalidCredentials,
    );
    expect(authErrorText({ code: "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL" }, en)).toBe(
      en.auth.emailTaken,
    );
    expect(authErrorText({ code: "INVALID_PASSWORD" }, zh)).toBe(zh.settings.wrongPassword);
  });

  test("recognises the rate limit by status, since it has no code", () => {
    expect(authErrorText({ status: 429 }, zh)).toBe(zh.auth.tooManyAttempts);
  });

  test("never shows an unknown error's English message", () => {
    const error = { status: 500, code: "SOMETHING_NEW", message: "Something broke" };
    expect(authErrorText(error, zh)).toBe(zh.auth.genericError);
    expect(authErrorText(error, zh, zh.settings.linkError)).toBe(zh.settings.linkError);
  });
});

test("no component shows better-auth's raw message", () => {
  const src = join(import.meta.dir, "../..");
  const offenders = readdirSync(src, { recursive: true, encoding: "utf8" }).filter(
    (file) =>
      file.endsWith(".tsx") && /\berror\.message\b/.test(readFileSync(join(src, file), "utf8")),
  );
  expect(offenders).toEqual([]);
});
