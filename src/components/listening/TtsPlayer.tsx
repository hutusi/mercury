"use client";

import { Pause, Play } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Callout } from "@/components/ui/callout";
import type { ScriptLine } from "@/content/types";
import { useT } from "@/lib/i18n/LocaleProvider";
import { createScriptSpeaker, ttsSupported, type ScriptSpeaker } from "@/lib/speech";
import { cn } from "@/lib/utils";

/**
 * Plays pre-generated neural audio when the exercise has it (ADR 0021) and
 * degrades to speaking the script with browser TTS when it doesn't — or when
 * the audio fails to load mid-session. The <audio> element is chrome-less on
 * purpose: native controls would expose seeking, which must stay unavailable
 * so maxPlays (exam single-play) can't be bypassed by scrubbing.
 */
export function TtsPlayer({
  script,
  audioUrl,
  maxPlays,
  className,
}: {
  script: ScriptLine[];
  audioUrl?: string | null;
  maxPlays?: number;
  className?: string;
}) {
  const t = useT();
  const [mounted, setMounted] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [lineIndex, setLineIndex] = useState(-1);
  const [playCount, setPlayCount] = useState(0);
  const [audioProgress, setAudioProgress] = useState(0);
  const [resumable, setResumable] = useState(false);
  const [audioFailed, setAudioFailed] = useState(false);
  const speakerRef = useRef<ScriptSpeaker | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  // degradeToTts can be reached twice for one failure (the rejected play()
  // promise AND the element's onError) — a ref, not state, so the second
  // entry bails even before the re-render lands.
  const degradedRef = useRef(false);
  // Browser speech: the line a paused script resumes at, and the last line a
  // pause has already repeated (see pauseTts).
  const pausedLineRef = useRef<number | null>(null);
  const repeatedLineRef = useRef(-1);

  const audioMode = Boolean(audioUrl) && !audioFailed;

  // MUST be identity-stable: React 19 re-runs a changed ref callback's cleanup
  // on every render, and this cleanup pauses the element — an inline callback
  // here paused the media 13ms after play() (the click's own re-render),
  // rejecting it with AbortError and falsely degrading to browser TTS.
  // The pause-on-detach itself is load-bearing: a removed <audio> can keep
  // playing (Chrome) until GC'd.
  const attachAudio = useCallback((el: HTMLAudioElement | null) => {
    audioRef.current = el;
    if (!el) return;
    return () => {
      el.pause();
      audioRef.current = null;
    };
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- SSR mounted-gate: speech APIs only exist client-side
    setMounted(true);
    return () => speakerRef.current?.stop();
  }, []);

  if (!mounted) return null;

  if (!audioMode && !ttsSupported()) {
    return (
      <Callout variant="error" className={cn("p-4 text-sm", className)}>
        {t.listening.ttsUnsupported}
      </Callout>
    );
  }

  function degradeToTts() {
    // Fall through to the browser voice for the rest of the session. The
    // play counts as consumed only when most of the clip was actually heard:
    // a blanket refund would let exam takers replay single-play audio by
    // forcing a media error at 99%, while a fixed-seconds cutoff would eat
    // the only play when a minutes-long clip genuinely fails early. Unknown
    // duration refunds — a real early failure can predate metadata, and the
    // replay cheat needs the end of the clip, where duration is known.
    if (degradedRef.current) return;
    degradedRef.current = true;
    const el = audioRef.current;
    const consumed =
      !!el &&
      Number.isFinite(el.duration) &&
      el.duration > 0 &&
      el.currentTime / el.duration >= 0.8;
    el?.pause();
    setAudioFailed(true);
    setPlaying(false);
    setResumable(false);
    setAudioProgress(0);
    // Refund only the failed attempt — playCount is cumulative across audio
    // and TTS plays, so zeroing it would hand back earlier consumed plays
    // whenever maxPlays > 1.
    if (!consumed) setPlayCount((n) => Math.max(0, n - 1));
  }

  function playAudio() {
    const el = audioRef.current;
    if (!el) return;
    const fresh = el.ended || el.currentTime === 0;
    if (fresh) {
      if (maxPlays !== undefined && playCount >= maxPlays) return;
      el.currentTime = 0;
      setPlayCount((n) => n + 1);
    }
    setPlaying(true);
    setResumable(false);
    void el.play().catch(() => {
      if (el.error) {
        // A real media failure (network/decode/unsupported) — degrade.
        degradeToTts();
        return;
      }
      // Benign rejection: AbortError from an interrupting pause()/unmount or
      // NotAllowedError from autoplay policy. The media is healthy — sync the
      // UI, keep audio mode, and refund the play if nothing was heard yet.
      if (el.currentTime === 0) setPlayCount((n) => Math.max(0, n - 1));
      setPlaying(false);
      setResumable(el.currentTime > 0 && !el.ended);
    });
  }

  function pauseAudio() {
    const el = audioRef.current;
    if (!el) return;
    el.pause();
    setPlaying(false);
    setResumable(el.currentTime > 0 && !el.ended);
  }

  function playTts() {
    const resumeAt = pausedLineRef.current;
    if (resumeAt === null && maxPlays !== undefined && playCount >= maxPlays) return;
    pausedLineRef.current = null;
    speakerRef.current?.stop();
    const speaker = createScriptSpeaker(script, {
      onLineChange: setLineIndex,
      onEnd: () => {
        setPlaying(false);
        setLineIndex(-1);
      },
    });
    speakerRef.current = speaker;
    setPlaying(true);
    setResumable(false);
    if (resumeAt === null) {
      repeatedLineRef.current = -1;
      setPlayCount((n) => n + 1);
    }
    speaker.play(resumeAt ?? 0);
  }

  /**
   * Browser speech can't reliably pause mid-utterance, so a pause stops it and
   * resuming repeats the current line. With limited plays a line repeats only
   * once — the next pause on it moves on — or pausing over and over would
   * replay single-play audio one line at a time.
   */
  function pauseTts() {
    speakerRef.current?.stop();
    setPlaying(false);
    if (lineIndex < 0) {
      // Voices were still loading: nothing was heard, so nothing was spent.
      setPlayCount((n) => Math.max(0, n - 1));
      return;
    }
    let resumeAt = lineIndex;
    if (maxPlays !== undefined) {
      if (repeatedLineRef.current === lineIndex) resumeAt += 1;
      repeatedLineRef.current = lineIndex;
    }
    if (resumeAt >= script.length) {
      setLineIndex(-1);
      return;
    }
    pausedLineRef.current = resumeAt;
    setResumable(true);
  }

  const progress = audioMode
    ? audioProgress
    : lineIndex >= 0
      ? ((lineIndex + 1) / script.length) * 100
      : 0;
  const exhausted = !playing && !resumable && maxPlays !== undefined && playCount >= maxPlays;

  return (
    <div className={cn("rounded-xl border border-border bg-card p-5 shadow-raised", className)}>
      {audioMode && (
        <audio
          ref={attachAudio}
          src={audioUrl ?? undefined}
          preload="auto"
          onTimeUpdate={(e) => {
            const el = e.currentTarget;
            if (el.duration > 0) setAudioProgress((el.currentTime / el.duration) * 100);
          }}
          onEnded={() => {
            setPlaying(false);
            setResumable(false);
            setAudioProgress(0);
          }}
          onError={(e) => {
            const err = e.currentTarget.error;
            console.warn(
              `listening audio failed (code=${err?.code ?? "?"}: ${err?.message ?? "unknown"}) — degrading to browser TTS`,
            );
            degradeToTts();
          }}
        />
      )}
      <div className="flex items-center gap-4">
        <button
          onClick={playing ? (audioMode ? pauseAudio : pauseTts) : audioMode ? playAudio : playTts}
          disabled={exhausted}
          className={cn(
            "flex size-14 shrink-0 items-center justify-center rounded-full outline-hidden transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
            exhausted
              ? "bg-muted text-muted-foreground"
              : "bg-brand text-brand-foreground hover:bg-brand/90",
          )}
          aria-label={playing ? t.listening.pause : t.listening.play}
        >
          <span aria-hidden>
            {playing ? (
              <Pause className="size-6" fill="currentColor" />
            ) : (
              <Play className="ml-0.5 size-6" fill="currentColor" />
            )}
          </span>
        </button>
        <div className="min-w-0 flex-1">
          <p className="text-[0.9375rem] font-medium">
            {playing
              ? t.listening.playing
              : exhausted
                ? t.exams.audioOnce
                : resumable
                  ? t.listening.resume
                  : playCount > 0
                    ? t.listening.replay
                    : t.listening.play}
          </p>
          <div className="mt-2.5 h-1.5 overflow-hidden rounded-full bg-track">
            <div className="h-full rounded-full bg-brand" style={{ width: `${progress}%` }} />
          </div>
        </div>
      </div>
      <p className="mt-3.5 text-xs text-muted-foreground">
        {t.listening.listenFirst}
        {audioFailed && <> · {t.listening.usingBrowserTts}</>}
      </p>
    </div>
  );
}
