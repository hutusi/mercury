import type { ScriptLine } from "../content/types";

/**
 * Browser Web Speech API helpers. Client-only: every entry point checks for
 * window, and components using these must render behind a mounted gate to
 * avoid SSR/hydration mismatches.
 */

export function ttsSupported(): boolean {
  return typeof window !== "undefined" && "speechSynthesis" in window;
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike;

export interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
}

interface SpeechRecognitionEventLike {
  results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }>;
}

function recognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === "undefined") return null;
  const w = window as unknown as Record<string, unknown>;
  return (w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null) as SpeechRecognitionCtor | null;
}

export function sttSupported(): boolean {
  return recognitionCtor() !== null;
}

/** Voices load asynchronously in Chrome — resolve once they're available. */
export function loadVoices(timeoutMs = 2000): Promise<SpeechSynthesisVoice[]> {
  return new Promise((resolve) => {
    if (!ttsSupported()) return resolve([]);
    const synth = window.speechSynthesis;
    const existing = synth.getVoices();
    if (existing.length > 0) return resolve(existing);

    const timer = setTimeout(() => resolve(synth.getVoices()), timeoutMs);
    synth.addEventListener(
      "voiceschanged",
      () => {
        clearTimeout(timer);
        resolve(synth.getVoices());
      },
      { once: true },
    );
  });
}

/**
 * English voices ranked best-first so dialogue speakers A/B sound natural and
 * different. Quality beats locality: Edge's "Online (Natural)" neural voices,
 * Apple's Premium/Enhanced/Siri variants, and Chrome's remote Google voices all
 * outclass the legacy localService voices, which sound robotic. A remote voice
 * that fails mid-script is survivable — utterance.onerror advances to the next
 * line — so there is no reliability reason to prefer local voices.
 */
export function pickEnglishVoices(voices: SpeechSynthesisVoice[]): SpeechSynthesisVoice[] {
  const english = voices.filter((v) => v.lang.toLowerCase().startsWith("en"));
  if (english.length === 0) return [];
  const tier = (v: SpeechSynthesisVoice) => {
    if (/natural|neural/i.test(v.name)) return 4;
    if (/premium|enhanced|siri/i.test(v.name)) return 3;
    if (/^google/i.test(v.name)) return 2;
    return v.default ? 1 : 0;
  };
  const isUs = (v: SpeechSynthesisVoice) => /^en[-_]us/i.test(v.lang);
  return [...english].sort(
    (a, b) =>
      tier(b) - tier(a) || Number(isUs(b)) - Number(isUs(a)) || a.name.localeCompare(b.name),
  );
}

export interface ScriptSpeaker {
  /** Speak from the given line (default: the start). */
  play(fromLine?: number): void;
  stop(): void;
  readonly playing: boolean;
}

/**
 * Speaks a script line by line, alternating voices per speaker. One utterance
 * per line keeps each chunk short — Chrome silently cuts long utterances.
 * Always call stop() on unmount to prevent zombie audio across navigation.
 */
export function createScriptSpeaker(
  lines: ScriptLine[],
  options: {
    rate?: number;
    onLineChange?: (index: number) => void;
    onEnd?: () => void;
  } = {},
): ScriptSpeaker {
  const rate = options.rate ?? 0.95;
  let cancelled = false;
  let playing = false;
  let voiceBySpeaker: Partial<Record<ScriptLine["speaker"], SpeechSynthesisVoice>> = {};

  async function assignVoices() {
    const english = pickEnglishVoices(await loadVoices());
    if (english.length === 0) return;
    const primary = english[0];
    const distinct = english.find((v) => v.name !== primary.name) ?? primary;
    voiceBySpeaker = {
      A: primary,
      narrator: primary,
      B: distinct,
    };
  }

  function speakLine(index: number) {
    if (cancelled || index >= lines.length) {
      playing = false;
      if (!cancelled) options.onEnd?.();
      return;
    }
    const line = lines[index];
    options.onLineChange?.(index);
    const utterance = new SpeechSynthesisUtterance(line.text);
    utterance.lang = "en-US";
    utterance.rate = rate;
    const voice = voiceBySpeaker[line.speaker];
    if (voice) utterance.voice = voice;
    utterance.onend = () => speakLine(index + 1);
    utterance.onerror = () => speakLine(index + 1);
    window.speechSynthesis.speak(utterance);
  }

  return {
    get playing() {
      return playing;
    },
    play(fromLine = 0) {
      if (!ttsSupported() || playing) return;
      cancelled = false;
      playing = true;
      window.speechSynthesis.cancel();
      void assignVoices().then(() => {
        if (!cancelled) speakLine(fromLine);
      });
    },
    stop() {
      cancelled = true;
      playing = false;
      if (ttsSupported()) window.speechSynthesis.cancel();
    },
  };
}

export interface WordSpeaker {
  speak(text: string): void;
  stop(): void;
}

/**
 * Single-utterance speaker for headwords and example sentences. speak()
 * cancels anything in flight so a repeat click restarts; the generation
 * counter drops stale async voice loads after stop() or a newer speak().
 * Always call stop() on unmount to prevent zombie audio across navigation.
 */
export function createWordSpeaker(options: { rate?: number } = {}): WordSpeaker {
  const rate = options.rate ?? 0.95;
  let generation = 0;

  return {
    speak(text: string) {
      if (!ttsSupported()) return;
      const mine = ++generation;
      window.speechSynthesis.cancel();
      void loadVoices().then((voices) => {
        if (mine !== generation) return;
        const utterance = new SpeechSynthesisUtterance(text);
        utterance.lang = "en-US";
        utterance.rate = rate;
        const voice = pickEnglishVoices(voices)[0];
        if (voice) utterance.voice = voice;
        window.speechSynthesis.speak(utterance);
      });
    },
    stop() {
      generation++;
      if (ttsSupported()) window.speechSynthesis.cancel();
    },
  };
}

export interface Recognizer {
  start(): void;
  /** End the take; late results still arrive, then `onEnd` fires, within about two seconds. */
  stop(): void;
  /** Drop the take: no callback fires after this. */
  abort(): void;
}

/**
 * Errors that end the take: a retry can't fix them or, for `aborted`, isn't
 * ours to make. The browser cancelled the recording, perhaps because the
 * learner told it to, so the microphone must not come back on by itself.
 * Browsers follow each with `end`.
 */
const FATAL_RECOGNITION_ERRORS = new Set([
  "aborted",
  "not-allowed",
  "service-not-allowed",
  "audio-capture",
  "language-not-supported",
]);
/** A session that ends sooner than this having heard nothing is a misfire. */
const MISFIRE_MS = 1000;
/** Consecutive misfires before the take is given up. */
const MAX_MISFIRES = 3;
const MISFIRE_RETRY_MS = 500;
/** How long stop() waits for the browser's last words. */
const STOP_TIMEOUT_MS = 2000;

/**
 * Continuous English speech recognition with interim results.
 * Chrome/Edge only; caller must gate on sttSupported().
 *
 * `continuous` is only a request: browsers end a session by themselves after
 * a pause, a time limit, or a phrase (Android). A learner thinking mid-answer
 * is not done, so the recognizer starts the next session and keeps one
 * transcript, until stop(). It gives up — `onError`, then `onEnd` — on a
 * fatal error (above), or when sessions keep failing with nothing heard.
 * `onError("no-speech")` fires only when a whole take stayed silent.
 */
export function createRecognizer(
  callbacks: {
    onTranscript: (finalText: string, interimText: string) => void;
    onError?: (error: string) => void;
    onEnd?: () => void;
  },
  Ctor: SpeechRecognitionCtor | null = recognitionCtor(),
): Recognizer | null {
  if (!Ctor) return null;

  const recognition = new Ctor();
  recognition.lang = "en-US";
  recognition.continuous = true;
  recognition.interimResults = true;

  let state: "idle" | "listening" | "stopping" | "over" = "idle";
  // What earlier sessions heard, then the same plus the current one's results.
  let takeText = "";
  let finalText = "";
  let interimText = "";
  // Per session: the error that preceded `end`, and whether it heard anything.
  let sessionError: string | null = null;
  let sessionHeard = false;
  let sessionStartedAt = 0;
  let misfires = 0;
  let restartTimer: ReturnType<typeof setTimeout> | undefined;
  let stopTimer: ReturnType<typeof setTimeout> | undefined;

  function finish(error: string | null) {
    if (state === "over") return;
    state = "over";
    clearTimeout(restartTimer);
    clearTimeout(stopTimer);
    if (error) callbacks.onError?.(error);
    callbacks.onEnd?.();
  }

  function finishStopped() {
    finish(finalText ? null : "no-speech");
  }

  function startSession() {
    restartTimer = undefined;
    sessionError = null;
    sessionHeard = false;
    sessionStartedAt = Date.now();
    try {
      recognition.start();
    } catch {
      // Still winding down (InvalidStateError): treat it as a session that
      // ended at once.
      sessionEnded();
    }
  }

  function sessionEnded() {
    if (state === "over") return;
    // Words the browser never finalized would vanish with the session.
    if (interimText) {
      finalText = `${finalText} ${interimText}`.trim();
      interimText = "";
      callbacks.onTranscript(finalText, "");
    }
    takeText = finalText;
    if (state === "stopping") return finishStopped();
    if (sessionError && FATAL_RECOGNITION_ERRORS.has(sessionError)) return finish(sessionError);

    const misfired =
      !sessionHeard && (sessionError === "network" || Date.now() - sessionStartedAt < MISFIRE_MS);
    misfires = misfired ? misfires + 1 : 0;
    if (misfires >= MAX_MISFIRES) return finish(sessionError ?? "unknown");
    if (misfired) restartTimer = setTimeout(startSession, MISFIRE_RETRY_MS);
    else startSession();
  }

  recognition.onresult = (event) => {
    if (state === "over") return;
    // `results` holds the whole session; resultIndex marks only what changed,
    // and an unchanged result before it can still be interim. So rebuild.
    let final = takeText;
    let interim = "";
    for (let i = 0; i < event.results.length; i++) {
      const result = event.results[i];
      if (result.isFinal) {
        final = `${final} ${result[0].transcript.trim()}`.trim();
      } else {
        interim += result[0].transcript;
      }
    }
    finalText = final;
    interimText = interim.trim();
    sessionHeard = true;
    callbacks.onTranscript(finalText, interimText);
  };
  recognition.onerror = (event) => {
    sessionError = event.error;
  };
  recognition.onend = sessionEnded;

  return {
    start() {
      if (state !== "idle") return;
      state = "listening";
      startSession();
    },
    stop() {
      if (state !== "listening") return;
      state = "stopping";
      if (restartTimer !== undefined) {
        // Between sessions: there is no `end` to wait for.
        clearTimeout(restartTimer);
        finishStopped();
      } else {
        recognition.stop();
        stopTimer = setTimeout(() => {
          sessionEnded();
          recognition.abort();
        }, STOP_TIMEOUT_MS);
      }
    },
    abort() {
      state = "over";
      clearTimeout(restartTimer);
      clearTimeout(stopTimer);
      recognition.abort();
    },
  };
}
