import { dictionaries } from "../lib/i18n/dictionaries";
import * as content from "./load";

/**
 * The Chinese characters our own headings use, grouped by where they come
 * from. Tooling-only, like the loader it reads: `bun run content:fonts` cuts
 * one font file per group, and heading-glyphs.test.ts fails when content
 * needs a character no group has.
 */

/** What Noto Serif SC sets: Han, CJK punctuation, full-width forms. Newsreader has the rest. */
const HEADING_GLYPH = /[\p{Script=Han}\u3000-\u303f\uff00-\uffef]/gu;

const glyphsOf = (texts: string[]) => new Set(texts.join("").match(HEADING_GLYPH) ?? []);

function stringsIn(value: unknown): string[] {
  if (typeof value === "string") return [value];
  return value && typeof value === "object" ? Object.values(value).flatMap(stringsIn) : [];
}

/** Every `titleZh` at any depth: exercises, prompts, exams, exam sections, books, chapters. */
function titlesIn(value: unknown): string[] {
  if (!value || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, v]) =>
    key === "titleZh" && typeof v === "string" ? [v] : titlesIn(v),
  );
}

export type HeadingGlyphGroup = { name: string; glyphs: Set<string> };

/** Disjoint groups: each character belongs to the first one that needs it. */
export function headingGlyphGroups(): HeadingGlyphGroup[] {
  const { allVocab, ...rest } = content;
  const sources: [string, string[]][] = [
    // Every page needs some of these, so they are one file that stays cached.
    ["ui", stringsIn(dictionaries)],
    ["titles", titlesIn(rest)],
    // Flashcards and quizzes set the translation as a headline.
    ["vocab", allVocab.map((word) => word.translationZh)],
  ];
  const taken = new Set<string>();
  return sources.map(([name, texts]) => {
    const glyphs = glyphsOf(texts).difference(taken);
    for (const glyph of glyphs) taken.add(glyph);
    return { name, glyphs };
  });
}
