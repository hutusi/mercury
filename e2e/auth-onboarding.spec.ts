import { expect, test } from "@playwright/test";
import { fill } from "../src/lib/i18n/fill";
import { pickTrack, registerAndOnboard, registerUser, t } from "./helpers";

test("register → forced onboarding → dashboard", async ({ page }) => {
  await registerUser(page);

  // Onboarding shows the three track cards.
  await expect(page.getByRole("heading", { name: t.onboarding.title })).toBeVisible();

  await pickTrack(page, "toeic");

  // Today renders the route, led by a non-empty 今日计划 whose first stop is
  // the raised current card (the plan engine's fresh-account fallback
  // guarantees at least one item), with the streak in the margin.
  await expect(page.getByRole("heading", { name: t.plan.title })).toBeVisible();
  await expect(page.getByText(t.today.upNext, { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: t.plan.itemVocabNew })).toBeVisible();
  await expect(page.getByText(t.dashboard.streak)).toBeVisible();

  // Keyless regression: every e2e user is unverified — the verify banner must
  // be gated on email being enabled or it would leak onto every app page.
  await expect(page.getByText(t.auth.verifyBannerTitle)).toHaveCount(0);
});

test("sign-in: a wrong password is explained in Chinese, and the form supports autofill", async ({
  page,
}) => {
  await page.goto("/login");
  const email = page.locator("#email");
  const password = page.locator("#password");
  await expect(email).toHaveAttribute("autocomplete", "email");
  await expect(password).toHaveAttribute("autocomplete", "current-password");

  await email.fill("nobody@example.com");
  await password.fill("wrong-password");
  await page.getByRole("button", { name: t.auth.signIn, exact: true }).click();
  // Next's route announcer is an alert too.
  await expect(page.locator("form").getByRole("alert")).toHaveText(t.auth.invalidCredentials);
});

test("onboarding goal step: fill target + self-rating, then submit", async ({ page }) => {
  await registerUser(page);

  // Step 1 → step 2 shows the goal form for an exam track.
  await page.getByRole("button", { name: new RegExp(t.tracks.toeic) }).click();
  await page.getByRole("button", { name: t.onboarding.next }).click();
  await expect(page.getByRole("heading", { name: t.onboarding.goalTitle })).toBeVisible();
  await expect(page.getByText(t.onboarding.targetScoreLabel)).toBeVisible();

  await page.getByRole("button", { name: "800", exact: true }).click();
  await page.getByRole("button", { name: t.onboarding.levelIntermediate }).click();
  await page.getByRole("button", { name: t.onboarding.confirm }).click();
  await page.waitForURL("**/dashboard");
});

test("onboarding goal step can be skipped; business track hides exam fields", async ({ page }) => {
  await registerUser(page);

  await page.getByRole("button", { name: new RegExp(t.tracks.business) }).click();
  await page.getByRole("button", { name: t.onboarding.next }).click();
  await expect(page.getByRole("heading", { name: t.onboarding.goalTitle })).toBeVisible();
  await expect(page.getByText(t.onboarding.targetScoreLabel)).toBeHidden();

  await page.getByRole("button", { name: t.onboarding.skipGoal }).click();
  await page.waitForURL("**/dashboard");
});

test("new account sees first-run guidance until it completes an activity", async ({ page }) => {
  await registerAndOnboard(page, "toeic");

  // Fresh dashboard: orientation instead of a wall of zeros.
  await expect(page.getByRole("heading", { name: t.dashboard.welcomeTitle })).toBeVisible();

  // Completing one activity (grading a flashcard) clears the first-run state.
  await page.goto("/vocabulary/study");
  await page.getByText(t.vocab.flipHint).click();
  const goodButton = page.getByRole("button", { name: t.vocab.good, exact: true });
  await expect(goodButton).toBeVisible();
  await goodButton.click();
  // Wait until the grade has committed (the reviewed counter only increments
  // after the server action resolves) before navigating, so the activity write
  // has landed — the async Postgres write, unlike the old synchronous SQLite
  // one, isn't guaranteed to finish before an immediate page.goto.
  await expect(page.getByText(fill(t.vocab.reviewedLabel, { n: 1 }))).toBeVisible();

  await page.goto("/dashboard");
  await expect(page.getByRole("heading", { name: t.dashboard.welcomeTitle })).toBeHidden();
});

test("unauthenticated /dashboard redirects to /login", async ({ page }) => {
  await page.goto("/dashboard");
  await page.waitForURL("**/login");
  await expect(page.getByRole("heading", { name: t.auth.loginTitle })).toBeVisible();
});

test("keyless server hides email-verification surfaces", async ({ page }) => {
  // playwright.config.ts blanks RESEND_API_KEY: verification is not enforced
  // (the register test above still lands straight on onboarding), the login
  // page shows no forgot-password link, and the email-auth pages are absent.
  await page.goto("/login");
  await expect(page.getByRole("heading", { name: t.auth.loginTitle })).toBeVisible();
  await expect(page.getByRole("link", { name: t.auth.forgotPassword })).toHaveCount(0);

  for (const path of ["/forgot-password", "/reset-password", "/verify-email"]) {
    const response = await page.goto(path);
    expect(response?.status()).toBe(404);
  }
});

test("keyless server hides social sign-in buttons", async ({ page }) => {
  // playwright.config.ts blanks the OAuth vars, so the buttons (and their
  // divider) must be absent while the email form keeps working — the same
  // degradation contract as the AI features.
  await page.goto("/login");
  await expect(page.getByRole("heading", { name: t.auth.loginTitle })).toBeVisible();
  await expect(page.locator("#email")).toBeVisible();
  await expect(page.getByRole("button", { name: t.auth.continueWithGoogle })).toHaveCount(0);
  await expect(page.getByRole("button", { name: t.auth.continueWithGitHub })).toHaveCount(0);

  await page.goto("/register");
  await expect(page.getByRole("heading", { name: t.auth.registerTitle })).toBeVisible();
  await expect(page.getByRole("button", { name: t.auth.continueWithGoogle })).toHaveCount(0);
  await expect(page.getByRole("button", { name: t.auth.continueWithGitHub })).toHaveCount(0);
});
