import { expect, test, type Page } from "@playwright/test";
import { registerAndOnboard, t } from "./helpers";

const SPOKEN = "I would like to talk about a book that changed how I plan my working week";

test("speaking prompt renders with recorder or unsupported gate", async ({ page }) => {
  await registerAndOnboard(page, "toeic");

  await page.goto("/speaking");
  await page.locator('a[href^="/zh/speaking/"]').first().click();

  // Bilingual prompt is shown.
  await expect(page.getByRole("heading", { name: t.speaking.promptLabel })).toBeVisible();

  // Headless Chromium's SpeechRecognition availability varies by environment:
  // accept either the recorder UI or the graceful unsupported gate.
  const recorder = page.getByRole("button", { name: new RegExp(t.speaking.startPrep) });
  const gate = page.getByText(t.speaking.unsupported);
  await expect(recorder.or(gate).first()).toBeVisible();
});

test("speaking: record, review the transcript, submit into self-assessment", async ({ page }) => {
  // A scripted recognizer: one final phrase shortly after start(), onend on
  // stop() — the runner's whole flow without a microphone.
  await page.addInitScript((spoken) => {
    class FakeRecognition {
      lang = "en-US";
      continuous = true;
      interimResults = true;
      onresult: ((e: unknown) => void) | null = null;
      onerror: ((e: { error: string }) => void) | null = null;
      onend: (() => void) | null = null;
      start() {
        setTimeout(() => {
          this.onresult?.({
            resultIndex: 0,
            results: [{ isFinal: true, 0: { transcript: spoken } }],
          });
        }, 200);
      }
      stop() {
        setTimeout(() => this.onend?.(), 50);
      }
      abort() {}
    }
    (window as unknown as Record<string, unknown>).SpeechRecognition = FakeRecognition;
  }, SPOKEN);

  await registerAndOnboard(page, "toeic");
  await page.goto("/speaking");
  await page.locator('a[href^="/zh/speaking/"]').first().click();
  await page.waitForURL(/\/zh\/speaking\/[^/]+$/);

  await page.getByRole("button", { name: t.speaking.startPrep }).click();
  // Prompts with preparation time count down first; skip it.
  const skip = page.getByRole("button", { name: t.speaking.skipPrep });
  const stop = page.getByRole("button", { name: t.speaking.stop });
  await expect(skip.or(stop).first()).toBeVisible();
  if (await skip.isVisible()) await skip.click();

  await expect(page.getByText(t.speaking.recording)).toBeVisible();
  await expect(page.getByText(SPOKEN)).toBeVisible();
  await stop.click();

  // Review: the transcript is what gets graded.
  await expect(
    page.getByRole("heading", { name: new RegExp(t.speaking.transcript) }),
  ).toBeVisible();
  await page.getByRole("button", { name: t.speaking.submitForFeedback }).click();

  // Keyless: self-assessment, then a way on.
  await expect(page.getByText(t.speaking.selfAssessTitle, { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: t.speaking.checklist })).toBeVisible();
  await expect(page.getByRole("button", { name: t.speaking.again })).toBeVisible();
  await expect(page.getByRole("link", { name: t.reading.backToList })).toHaveAttribute(
    "href",
    "/zh/speaking",
  );
});

/** Open the first prompt and get past the preparation countdown. */
async function startTake(page: Page) {
  await registerAndOnboard(page, "toeic");
  await page.goto("/speaking");
  await page.locator('a[href^="/zh/speaking/"]').first().click();
  await page.waitForURL(/\/zh\/speaking\/[^/]+$/);
  await page.getByRole("button", { name: t.speaking.startPrep }).click();
  const skip = page.getByRole("button", { name: t.speaking.skipPrep });
  const stop = page.getByRole("button", { name: t.speaking.stop });
  await expect(skip.or(stop).first()).toBeVisible();
  if (await skip.isVisible()) await skip.click();
}

test("speaking: a pause that ends the browser's session doesn't end the take", async ({ page }) => {
  // Each session hears one phrase, then ends by itself, as Chrome does.
  await page.addInitScript(() => {
    const phrases = ["First I would explain the delay", "then I would offer a new date"];
    class PausingRecognition {
      onresult: ((e: unknown) => void) | null = null;
      onerror: ((e: { error: string }) => void) | null = null;
      onend: (() => void) | null = null;
      start() {
        const transcript = phrases.shift();
        if (!transcript) return;
        setTimeout(() => {
          this.onresult?.({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript } }] });
          this.onend?.();
        }, 1200);
      }
      stop() {
        setTimeout(() => this.onend?.(), 50);
      }
      abort() {}
    }
    (window as unknown as Record<string, unknown>).SpeechRecognition = PausingRecognition;
  });

  await startTake(page);
  const whole = page.getByText("First I would explain the delay then I would offer a new date");
  await expect(whole).toBeVisible();
  await expect(page.getByText(t.speaking.recording)).toBeVisible();
  await page.getByRole("button", { name: t.speaking.stop }).click();

  // The take reports the seconds it ran, not the whole allowance.
  const heading = page.getByRole("heading", { name: new RegExp(t.speaking.transcript) });
  await expect(heading).toBeVisible();
  await expect(whole).toBeVisible();
  const seconds = Number(/\d+/.exec((await heading.textContent()) ?? "")?.[0]);
  expect(seconds).toBeGreaterThanOrEqual(2);
  expect(seconds).toBeLessThan(15);
});

test("speaking: an unreachable speech service says so and offers the self-check", async ({
  page,
}) => {
  await page.addInitScript(() => {
    class OfflineRecognition {
      onresult: ((e: unknown) => void) | null = null;
      onerror: ((e: { error: string }) => void) | null = null;
      onend: (() => void) | null = null;
      start() {
        setTimeout(() => {
          this.onerror?.({ error: "network" });
          this.onend?.();
        }, 50);
      }
      stop() {}
      abort() {}
    }
    (window as unknown as Record<string, unknown>).SpeechRecognition = OfflineRecognition;
  });

  await startTake(page);
  await expect(page.getByText(t.speaking.recognitionFailed)).toBeVisible();
  await expect(page.getByRole("heading", { name: t.speaking.checklist })).toBeVisible();
  // Not a dead end: the recorder is ready for another try.
  await expect(page.getByRole("button", { name: t.speaking.startPrep })).toBeVisible();
});

test("speaking: recognition failing mid-take keeps the words and offers the self-check", async ({
  page,
}) => {
  await page.addInitScript(() => {
    let sessions = 0;
    class DroppingRecognition {
      onresult: ((e: unknown) => void) | null = null;
      onerror: ((e: { error: string }) => void) | null = null;
      onend: (() => void) | null = null;
      start() {
        const first = sessions++ === 0;
        setTimeout(() => {
          if (first) {
            this.onresult?.({
              resultIndex: 0,
              results: [{ isFinal: true, 0: { transcript: "Hi" } }],
            });
          }
          this.onerror?.({ error: "network" });
          this.onend?.();
        }, 50);
      }
      stop() {}
      abort() {}
    }
    (window as unknown as Record<string, unknown>).SpeechRecognition = DroppingRecognition;
  });

  await startTake(page);
  await expect(page.getByText(t.speaking.recognitionFailed)).toBeVisible();
  await expect(page.getByText("Hi", { exact: true })).toBeVisible();
  // Two letters can't be graded, so the self-check is the way on.
  await expect(page.getByRole("button", { name: t.speaking.submitForFeedback })).toBeDisabled();
  await expect(page.getByRole("heading", { name: t.speaking.checklist })).toBeVisible();
});

test("speaking: a silent take's late error doesn't follow into the next one", async ({ page }) => {
  await page.addInitScript(() => {
    class SilentRecognition {
      onresult: ((e: unknown) => void) | null = null;
      onerror: ((e: { error: string }) => void) | null = null;
      onend: (() => void) | null = null;
      start() {}
      stop() {
        setTimeout(() => {
          this.onend?.();
          document.documentElement.dataset.lateEnd = "1";
        }, 1000);
      }
      abort() {}
    }
    (window as unknown as Record<string, unknown>).SpeechRecognition = SilentRecognition;
  });

  await startTake(page);
  await page.getByRole("button", { name: t.speaking.stop }).click();
  await page.getByRole("button", { name: t.speaking.again }).click();
  // The first take ends only now, while the second is in preparation.
  await expect(page.getByRole("button", { name: t.speaking.skipPrep })).toBeVisible();
  await expect(page.locator("html[data-late-end]")).toBeAttached();
  await page.getByRole("button", { name: t.speaking.skipPrep }).click();
  await expect(page.getByText(t.speaking.recording)).toBeVisible();
  await expect(page.getByText(t.speaking.noSpeech)).toHaveCount(0);
});

test("speaking: submitting waits for the last words", async ({ page }) => {
  await page.addInitScript(() => {
    class SlowRecognition {
      onresult: ((e: unknown) => void) | null = null;
      onerror: ((e: { error: string }) => void) | null = null;
      onend: (() => void) | null = null;
      start() {
        setTimeout(() => {
          this.onresult?.({
            resultIndex: 0,
            results: [
              { isFinal: true, 0: { transcript: "My answer is" } },
              { isFinal: false, 0: { transcript: " to change the date" } },
            ],
          });
        }, 100);
      }
      stop() {
        // Held back until the test has looked at the review screen.
        document.addEventListener("finish-recognition", () => this.onend?.(), { once: true });
      }
      abort() {}
    }
    (window as unknown as Record<string, unknown>).SpeechRecognition = SlowRecognition;
  });

  await startTake(page);
  const whole = page.getByText("My answer is to change the date");
  await expect(whole).toBeVisible();
  await page.getByRole("button", { name: t.speaking.stop }).click();

  // Nothing vanishes from the transcript, and it can't be sent half done.
  const submit = page.getByRole("button", { name: t.speaking.submitForFeedback });
  await expect(whole).toBeVisible();
  await expect(submit).toBeDisabled();
  await page.evaluate(() => document.dispatchEvent(new Event("finish-recognition")));
  await expect(submit).toBeEnabled();
  await expect(whole).toBeVisible();
});

test("speaking: a reload before the last words settle keeps them", async ({ page }) => {
  await page.addInitScript(() => {
    class UnsettledRecognition {
      onresult: ((e: unknown) => void) | null = null;
      onerror: ((e: { error: string }) => void) | null = null;
      onend: (() => void) | null = null;
      start() {
        setTimeout(() => {
          this.onresult?.({
            resultIndex: 0,
            results: [
              { isFinal: true, 0: { transcript: "My answer is" } },
              { isFinal: false, 0: { transcript: " to change the date" } },
            ],
          });
        }, 100);
      }
      stop() {}
      abort() {}
    }
    (window as unknown as Record<string, unknown>).SpeechRecognition = UnsettledRecognition;
  });

  await startTake(page);
  const whole = page.getByText("My answer is to change the date");
  await expect(whole).toBeVisible();
  await page.getByRole("button", { name: t.speaking.stop }).click();
  await expect(page.getByRole("button", { name: t.speaking.submitForFeedback })).toBeDisabled();
  await page.reload();
  await expect(whole).toBeVisible();
  await expect(page.getByRole("button", { name: t.speaking.submitForFeedback })).toBeEnabled();
});

test("speaking: a stop that arrives after the take has ended changes nothing", async ({ page }) => {
  await page.addInitScript((spoken) => {
    class CancellableRecognition {
      onresult: ((e: unknown) => void) | null = null;
      onerror: ((e: { error: string }) => void) | null = null;
      onend: (() => void) | null = null;
      start() {
        (window as unknown as Record<string, unknown>).cancelRecognition = () => {
          this.onerror?.({ error: "aborted" });
          this.onend?.();
        };
        setTimeout(() => {
          this.onresult?.({
            resultIndex: 0,
            results: [{ isFinal: true, 0: { transcript: spoken } }],
          });
        }, 100);
      }
      stop() {}
      abort() {}
    }
    (window as unknown as Record<string, unknown>).SpeechRecognition = CancellableRecognition;
  }, SPOKEN);

  await startTake(page);
  await expect(page.getByText(SPOKEN)).toBeVisible();
  // In one task, so the screen has no chance to swap the button out between
  // them. The countdown's last tick can land in the same gap.
  await page.getByRole("button", { name: t.speaking.stop }).evaluate((stop: HTMLElement) => {
    (window as unknown as { cancelRecognition: () => void }).cancelRecognition();
    stop.click();
  });
  await expect(page.getByText(t.speaking.interrupted)).toBeVisible();
  await expect(page.getByRole("button", { name: t.speaking.submitForFeedback })).toBeEnabled();
});

test("speaking: skipping as the preparation runs out starts one recording", async ({ page }) => {
  await page.addInitScript((skipLabel) => {
    const counter = window as unknown as { starts: number; prepOver: boolean };
    counter.starts = 0;
    class CountingRecognition {
      onresult = null;
      onerror = null;
      onend = null;
      start() {
        counter.starts++;
      }
      stop() {}
      abort() {}
    }
    (window as unknown as Record<string, unknown>).SpeechRecognition = CountingRecognition;
    // Once prepOver is set the clock is past the deadline, and the click lands
    // right after the countdown's last tick, before the screen has changed.
    const now = Date.now;
    Date.now = () => now() + (counter.prepOver ? 120_000 : 0);
    const setIntervalOriginal = window.setInterval;
    window.setInterval = ((tick: () => void, ms: number) =>
      setIntervalOriginal(() => {
        const last = counter.prepOver;
        tick();
        if (!last) return;
        counter.prepOver = false;
        for (const button of document.querySelectorAll("button")) {
          if (button.textContent?.trim() === skipLabel) button.click();
        }
      }, ms)) as typeof window.setInterval;
  }, t.speaking.skipPrep);

  await registerAndOnboard(page, "toeic");
  await page.goto("/speaking/toeic-s-001");
  await page.getByRole("button", { name: t.speaking.startPrep }).click();
  await expect(page.getByRole("button", { name: t.speaking.skipPrep })).toBeVisible();
  await page.evaluate(() => {
    (window as unknown as { prepOver: boolean }).prepOver = true;
  });
  await expect(page.getByRole("button", { name: t.speaking.skipPrep })).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { starts: number }).starts)).toBe(1);
});

test("speaking: a failed submit's error doesn't follow into the next take", async ({ page }) => {
  await page.addInitScript((spoken) => {
    class ScriptedRecognition {
      onresult: ((e: unknown) => void) | null = null;
      onerror: ((e: { error: string }) => void) | null = null;
      onend: (() => void) | null = null;
      start() {
        setTimeout(() => {
          this.onresult?.({
            resultIndex: 0,
            results: [{ isFinal: true, 0: { transcript: spoken } }],
          });
        }, 100);
      }
      stop() {
        setTimeout(() => this.onend?.(), 50);
      }
      abort() {}
    }
    (window as unknown as Record<string, unknown>).SpeechRecognition = ScriptedRecognition;
  }, SPOKEN);

  await startTake(page);
  await expect(page.getByText(SPOKEN)).toBeVisible();
  await page.getByRole("button", { name: t.speaking.stop }).click();
  await page.route("**/speaking/**", (route) =>
    route.request().method() === "POST" ? route.abort() : route.continue(),
  );
  await page.getByRole("button", { name: t.speaking.submitForFeedback }).click();
  await expect(page.getByText(t.common.submitRetry)).toBeVisible();

  await page.getByRole("button", { name: t.speaking.again }).click();
  await page.getByRole("button", { name: t.speaking.skipPrep }).click();
  await expect(page.getByText(SPOKEN)).toBeVisible();
  await page.getByRole("button", { name: t.speaking.stop }).click();
  await expect(page.getByRole("button", { name: t.speaking.submitForFeedback })).toBeEnabled();
  await expect(page.getByText(t.common.submitRetry)).toHaveCount(0);
});

test("speaking: a microphone refused at once ends the take", async ({ page }) => {
  await page.addInitScript(() => {
    class DeniedRecognition {
      onresult: ((e: unknown) => void) | null = null;
      onerror: ((e: { error: string }) => void) | null = null;
      onend: (() => void) | null = null;
      start() {
        this.onerror?.({ error: "not-allowed" });
        this.onend?.();
      }
      stop() {}
      abort() {}
    }
    (window as unknown as Record<string, unknown>).SpeechRecognition = DeniedRecognition;
  });

  await startTake(page);
  await expect(page.getByText(t.speaking.micDenied)).toBeVisible();
  await expect(page.getByText(t.speaking.recording)).toHaveCount(0);
  await expect(page.getByRole("button", { name: t.speaking.startPrep })).toBeVisible();
});
