import { and, asc, count, eq, gte, lt, lte, notExists, sql } from "drizzle-orm";
import { cache } from "react";
import type { Track } from "../../content/types";
import { composeAudioUrl } from "../audio-url";
import { db } from "../db";
import { reviewLogs, srsCards, vocabWords } from "../db/schema";
import type { GlossEntry } from "../gloss-core";
import { calendarDay, learnerDayRange } from "../streak-core";
import { MAX_DUE_PER_SESSION, MAX_NEW_PER_SESSION, NEW_CARD_STATE } from "../srs";

export { MAX_DUE_PER_SESSION, MAX_NEW_PER_SESSION } from "../srs";

/**
 * Due/fresh counts only — the daily plan needs two integers, not 575
 * detoasted content rows. cache(): the shell's nav badge, the plan, and the
 * vocabulary page all ask in the same render.
 */
export const getVocabCounts = cache(async (userId: string) => {
  const [[words], [cards]] = await Promise.all([
    db.select({ total: count() }).from(vocabWords),
    db
      .select({
        started: count(),
        due: count(sql`case when ${srsCards.dueAt} <= now() then 1 end`),
      })
      .from(srsCards)
      .where(eq(srsCards.userId, userId)),
  ]);
  return {
    dueCount: cards.due,
    freshCount: words.total - cards.started,
    learnedCount: cards.started,
  };
});

/**
 * Due cards first learned before `dayStart` — the daily plan's review target
 * (ADR 0033). A card learned today and due again after an "Again" belongs to
 * today's new-word stop: the plan's progress counts its reviews there
 * (getPlanFacts), so including it here would set a target no review can meet.
 */
export async function countDueReviewCards(userId: string, dayStart: Date): Promise<number> {
  const [row] = await db
    .select({ due: count() })
    .from(srsCards)
    .where(
      and(
        eq(srsCards.userId, userId),
        sql`${srsCards.dueAt} <= now()`,
        lt(srsCards.createdAt, dayStart),
      ),
    );
  return row?.due ?? 0;
}

/**
 * The web word list: every word on every track (ADR 0029) with only what a row
 * shows, and which ones the learner has started. Counts come from
 * getVocabCounts, which the shell has already asked for in the same render.
 */
export async function getVocabWordList(userId: string) {
  const [words, cards] = await Promise.all([
    db
      .select({
        id: vocabWords.id,
        track: vocabWords.track,
        topic: vocabWords.topic,
        headword: vocabWords.headword,
        ipa: vocabWords.ipa,
        pos: vocabWords.pos,
        translationZh: vocabWords.translationZh,
      })
      .from(vocabWords)
      .orderBy(vocabWords.sortOrder),
    db.select({ wordId: srsCards.wordId }).from(srsCards).where(eq(srsCards.userId, userId)),
  ]);
  return { words, startedIds: new Set(cards.map((c) => c.wordId)) };
}

/**
 * Full word rows (one track, or all when null) plus per-user SRS aggregates,
 * for `GET /api/v1/vocab/overview`: the rows are part of the v1 contract.
 */
export async function getVocabOverview(userId: string, track: Track | null) {
  const [words, cards] = await Promise.all([
    db.query.vocabWords.findMany({
      where: track ? eq(vocabWords.track, track) : undefined,
      orderBy: vocabWords.sortOrder,
    }),
    db
      .select({ wordId: srsCards.wordId, dueAt: srsCards.dueAt })
      .from(srsCards)
      .innerJoin(vocabWords, eq(srsCards.wordId, vocabWords.id))
      .where(and(eq(srsCards.userId, userId), track ? eq(vocabWords.track, track) : undefined)),
  ]);

  const now = Date.now();
  const startedIds = new Set(cards.map((c) => c.wordId));
  const dueIds = new Set(cards.filter((c) => c.dueAt.getTime() <= now).map((c) => c.wordId));

  return {
    words,
    startedIds,
    dueIds,
    dueCount: dueIds.size,
    freshCount: words.length - startedIds.size,
    learnedCount: startedIds.size,
  };
}

/**
 * Due cards (oldest first) topped up with unseen words, for a study session.
 *
 * The two halves filter independently: the web (ADR 0029) reviews due cards
 * across every track, and its unfiltered new-word top-up serves the goal
 * pack first via `newPriorityTrack`, spilling over to the other packs only
 * once the goal pack is exhausted — without the priority, the top-up would
 * follow raw seed order across tracks. Passing one track for both halves
 * preserves the v1 `?track=` contract (priority is moot when filtered).
 */
export async function getStudyQueue(
  userId: string,
  {
    dueTrack,
    newTrack,
    newPriorityTrack,
  }: { dueTrack: Track | null; newTrack: Track | null; newPriorityTrack?: Track },
) {
  const [dueRows, newRows] = await Promise.all([
    db
      .select({
        word: vocabWords,
        easeFactor: srsCards.easeFactor,
        intervalDays: srsCards.intervalDays,
        repetitions: srsCards.repetitions,
        lapses: srsCards.lapses,
      })
      .from(srsCards)
      .innerJoin(vocabWords, eq(srsCards.wordId, vocabWords.id))
      .where(
        and(
          eq(srsCards.userId, userId),
          dueTrack ? eq(vocabWords.track, dueTrack) : undefined,
          lte(srsCards.dueAt, new Date()),
        ),
      )
      .orderBy(asc(srsCards.dueAt))
      .limit(MAX_DUE_PER_SESSION),
    db
      .select({ word: vocabWords })
      .from(vocabWords)
      .where(
        and(
          newTrack ? eq(vocabWords.track, newTrack) : undefined,
          notExists(
            db
              .select({ wordId: srsCards.wordId })
              .from(srsCards)
              .where(and(eq(srsCards.userId, userId), eq(srsCards.wordId, vocabWords.id))),
          ),
        ),
      )
      .orderBy(
        ...(newPriorityTrack
          ? [sql`case when ${vocabWords.track} = ${newPriorityTrack} then 0 else 1 end`]
          : []),
        asc(vocabWords.sortOrder),
      )
      .limit(MAX_NEW_PER_SESSION),
  ]);

  // Each card carries its scheduler state — pinned in the v1 contract for
  // clients that want to surface it (the web UI deliberately doesn't).
  // audioUrl (headword pronunciation, ADR 0023) composes the Blob origin.
  return [
    ...dueRows.map(({ word, easeFactor, intervalDays, repetitions, lapses }) => ({
      ...word,
      wordId: word.id,
      audioUrl: composeAudioUrl(word.audioUrl),
      isNew: false,
      srs: { easeFactor, intervalDays, repetitions, lapses },
    })),
    ...newRows.map(({ word }) => ({
      ...word,
      wordId: word.id,
      audioUrl: composeAudioUrl(word.audioUrl),
      isNew: true,
      srs: NEW_CARD_STATE,
    })),
  ];
}

/**
 * Words the learner reviewed today (learner-local day), for the dotted
 * "you just met this word" highlight in reading passages and book chapters.
 * Bounded: a day's reviews, capped well above any real session.
 */
export const getReviewedGlossesToday = cache(
  async (userId: string, timeZone: string): Promise<GlossEntry[]> => {
    const { start, end } = learnerDayRange(calendarDay(new Date(), timeZone), timeZone);
    return db
      .selectDistinctOn([vocabWords.id], {
        wordId: vocabWords.id,
        headword: vocabWords.headword,
        translationZh: vocabWords.translationZh,
        ipa: vocabWords.ipa,
        pos: vocabWords.pos,
      })
      .from(reviewLogs)
      .innerJoin(srsCards, eq(srsCards.id, reviewLogs.cardId))
      .innerJoin(vocabWords, eq(vocabWords.id, srsCards.wordId))
      .where(
        and(
          eq(reviewLogs.userId, userId),
          gte(reviewLogs.reviewedAt, start),
          lt(reviewLogs.reviewedAt, end),
        ),
      )
      .orderBy(vocabWords.id)
      .limit(200);
  },
);
