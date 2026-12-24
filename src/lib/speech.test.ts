import { afterEach, beforeEach, describe, expect, it, jest } from "bun:test";
import { createRecognizer, pickEnglishVoices, type SpeechRecognitionLike } from "./speech";

function voice(
  name: string,
  lang: string,
  opts: { localService?: boolean; default?: boolean } = {},
): SpeechSynthesisVoice {
  return {
    name,
    lang,
    localService: opts.localService ?? false,
    default: opts.default ?? false,
    voiceURI: name,
  } as SpeechSynthesisVoice;
}

describe("pickEnglishVoices", () => {
  it("prefers Edge neural voices over legacy local defaults", () => {
    const ranked = pickEnglishVoices([
      voice("Microsoft David - English (United States)", "en-US", {
        localService: true,
        default: true,
      }),
      voice("Microsoft Aria Online (Natural) - English (United States)", "en-US"),
    ]);
    expect(ranked[0].name).toContain("Natural");
  });

  it("prefers Chrome's remote Google voice over the robotic local default", () => {
    const ranked = pickEnglishVoices([
      voice("Fred", "en-US", { localService: true, default: true }),
      voice("Google US English", "en-US"),
    ]);
    expect(ranked[0].name).toBe("Google US English");
  });

  it("prefers Apple Premium/Enhanced voices over plain system voices", () => {
    const ranked = pickEnglishVoices([
      voice("Samantha", "en-US", { localService: true, default: true }),
      voice("Ava (Premium)", "en-US", { localService: true }),
    ]);
    expect(ranked[0].name).toBe("Ava (Premium)");
  });

  it("prefers en-US within the same quality tier", () => {
    const ranked = pickEnglishVoices([
      voice("Microsoft Sonia Online (Natural) - English (United Kingdom)", "en-GB"),
      voice("Microsoft Aria Online (Natural) - English (United States)", "en-US"),
    ]);
    expect(ranked[0].lang).toBe("en-US");
  });

  it("ranks quality above locale: a natural en-GB voice beats a legacy en-US voice", () => {
    const ranked = pickEnglishVoices([
      voice("Fred", "en-US", { localService: true, default: true }),
      voice("Microsoft Sonia Online (Natural) - English (United Kingdom)", "en-GB"),
    ]);
    expect(ranked[0].name).toContain("Sonia");
  });

  it("keeps the default as a tiebreak among otherwise-equal legacy voices", () => {
    const ranked = pickEnglishVoices([
      voice("Zed", "en-US", { localService: true }),
      voice("Samantha", "en-US", { localService: true, default: true }),
    ]);
    expect(ranked[0].name).toBe("Samantha");
  });

  it("sorts deterministically by name when tiers and locale tie", () => {
    const ranked = pickEnglishVoices([
      voice("Victoria", "en-US", { localService: true }),
      voice("Alex", "en-US", { localService: true }),
    ]);
    expect(ranked.map((v) => v.name)).toEqual(["Alex", "Victoria"]);
  });

  it("filters to English and returns [] when none exist", () => {
    expect(pickEnglishVoices([voice("Ting-Ting", "zh-CN")])).toEqual([]);
    expect(pickEnglishVoices([])).toEqual([]);
    const mixed = pickEnglishVoices([voice("Ting-Ting", "zh-CN"), voice("Karen", "en-AU")]);
    expect(mixed.map((v) => v.name)).toEqual(["Karen"]);
  });
});

describe("createRecognizer", () => {
  /** A browser recognizer driven by hand: say(), fail() and end() a session. */
  class FakeRecognition implements SpeechRecognitionLike {
    static last: FakeRecognition;
    lang = "";
    continuous = false;
    interimResults = false;
    onresult: SpeechRecognitionLike["onresult"] = null;
    onerror: SpeechRecognitionLike["onerror"] = null;
    onend: SpeechRecognitionLike["onend"] = null;
    starts = 0;
    stops = 0;
    constructor() {
      FakeRecognition.last = this;
    }
    start() {
      this.starts++;
    }
    stop() {
      this.stops++;
    }
    abort() {}
    say(transcript: string, isFinal = true) {
      this.onresult?.({ resultIndex: 0, results: [{ isFinal, 0: { transcript } }] });
    }
    fail(error: string) {
      this.onerror?.({ error });
      this.onend?.();
    }
    end() {
      this.onend?.();
    }
  }

  function record() {
    const log = { text: "", interim: "", errors: [] as string[], ends: 0 };
    const recognizer = createRecognizer(
      {
        onTranscript: (final, interim) => {
          log.text = final;
          log.interim = interim;
        },
        onError: (error) => log.errors.push(error),
        onEnd: () => log.ends++,
      },
      FakeRecognition,
    )!;
    recognizer.start();
    return { recognizer, browser: FakeRecognition.last, log };
  }

  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it("keeps listening when the browser ends a session after a pause", () => {
    const { recognizer, browser, log } = record();
    browser.say("I think the main reason");
    jest.advanceTimersByTime(5_000);
    browser.end();
    expect(browser.starts).toBe(2);
    expect(log.ends).toBe(0);

    // A silent stretch reports no-speech; mid-take that is not an error.
    jest.advanceTimersByTime(8_000);
    browser.fail("no-speech");
    expect(browser.starts).toBe(3);
    expect(log.errors).toEqual([]);

    browser.say("is the cost");
    recognizer.stop();
    browser.end();
    expect(log.text).toBe("I think the main reason is the cost");
    expect(log.ends).toBe(1);
    expect(browser.starts).toBe(3);
  });

  it("keeps words the browser never finalized", () => {
    const { browser, log } = record();
    browser.say("half a thought", false);
    expect(log).toMatchObject({ text: "", interim: "half a thought" });
    browser.end();
    expect(log).toMatchObject({ text: "half a thought", interim: "" });
    browser.say("and the rest");
    expect(log.text).toBe("half a thought and the rest");
  });

  it("gives up at once on errors a retry can't fix", () => {
    for (const error of ["not-allowed", "service-not-allowed", "audio-capture"]) {
      const { browser, log } = record();
      browser.fail(error);
      jest.advanceTimersByTime(10_000);
      expect(log).toMatchObject({ errors: [error], ends: 1 });
      expect(browser.starts).toBe(1);
    }
  });

  it("gives up on an unreachable service after a few slow tries", () => {
    const { browser, log } = record();
    for (let i = 0; i < 3; i++) {
      expect(log.ends).toBe(0);
      jest.advanceTimersByTime(4_000);
      browser.fail("network");
    }
    jest.advanceTimersByTime(10_000);
    expect(log).toMatchObject({ errors: ["network"], ends: 1 });
    expect(browser.starts).toBe(3);
  });

  it("never spins when sessions end the moment they start", () => {
    const { browser, log } = record();
    for (let i = 0; i < 20; i++) {
      browser.end();
      jest.advanceTimersByTime(500);
    }
    expect(browser.starts).toBe(3);
    expect(log).toMatchObject({ errors: ["unknown"], ends: 1 });
  });

  it("forgives a network blip once words come through again", () => {
    const { browser, log } = record();
    for (let i = 0; i < 5; i++) {
      browser.fail("network");
      jest.advanceTimersByTime(500);
      browser.say(`part ${i}`);
      jest.advanceTimersByTime(2_000);
      browser.end();
    }
    expect(log).toMatchObject({ text: "part 0 part 1 part 2 part 3 part 4", errors: [], ends: 0 });
  });

  it("stops cleanly between two sessions, with no end event to wait for", () => {
    const { recognizer, browser, log } = record();
    browser.end();
    recognizer.stop();
    expect(log.ends).toBe(1);
    jest.advanceTimersByTime(10_000);
    expect(browser.starts).toBe(1);
  });

  it("reports silence only when the whole take was silent", () => {
    const { recognizer, browser, log } = record();
    recognizer.stop();
    browser.end();
    expect(log).toMatchObject({ errors: ["no-speech"], ends: 1 });
  });

  it("goes quiet after abort", () => {
    const { recognizer, browser, log } = record();
    browser.say("half a phr", false);
    recognizer.abort();
    browser.say("too late");
    browser.end();
    jest.advanceTimersByTime(10_000);
    // The unfinished phrase isn't promoted either: it would land in the next take.
    expect(log).toEqual({ text: "", interim: "half a phr", errors: [], ends: 0 });
    expect(browser.starts).toBe(1);
  });
});
