import { and, asc, desc, eq, sql } from "drizzle-orm";
import type { ExamSection, ExamTrack } from "../../content/types";
import { db } from "../db";
import { mockExamAttempts, mockExams } from "../db/schema";

/** A section without its content: what lists and intros show. */
export type ExamSectionMeta = Pick<
  ExamSection,
  "id" | "kind" | "title" | "titleZh" | "durationSeconds"
> & { questionCount: number };

/**
 * An exam as lists and intros need it. `sections` holds every passage, script,
 * question and answer key (20–45 KB per exam), so Postgres reduces it to the
 * metadata and the content never leaves the database.
 */
const examSummary = {
  id: mockExams.id,
  track: mockExams.track,
  title: mockExams.title,
  titleZh: mockExams.titleZh,
  descriptionZh: mockExams.descriptionZh,
  totalQuestions: mockExams.totalQuestions,
  sections: sql<ExamSectionMeta[]>`(
    select jsonb_agg(
      jsonb_build_object(
        'id', s.value->'id',
        'kind', s.value->'kind',
        'title', s.value->'title',
        'titleZh', s.value->'titleZh',
        'durationSeconds', s.value->'durationSeconds',
        'questionCount', (
          select coalesce(sum(jsonb_array_length(g.value->'questions')), 0)
          from jsonb_array_elements(s.value->'groups') as g
        )
      )
      order by s.ordinality
    )
    from jsonb_array_elements(${mockExams.sections}) with ordinality as s
  )`,
};

/**
 * Exams for one exam track (or all when null) plus the user's attempt history.
 * Callers with a business goal default to null — the mini exams are the
 * reverse funnel's benchmark hook.
 */
export async function listExamsWithAttempts(userId: string, track: ExamTrack | null) {
  const [exams, attempts] = await Promise.all([
    db
      .select(examSummary)
      .from(mockExams)
      .where(track ? eq(mockExams.track, track) : undefined)
      // Deterministic listing now that a track has more than one exam; the
      // id slugs happen to sort mini before standard within a track.
      .orderBy(asc(mockExams.id)),
    // History metadata only. Each attempt row drags an immutable
    // sectionsSnapshot (~40 KB for a standard exam) — 20 of them made this
    // the heaviest read in the app for a table that shows five fields.
    db
      .select({
        id: mockExamAttempts.id,
        examId: mockExamAttempts.examId,
        status: mockExamAttempts.status,
        startedAt: mockExamAttempts.startedAt,
        completedAt: mockExamAttempts.completedAt,
        estimate: mockExamAttempts.estimate,
      })
      .from(mockExamAttempts)
      .where(
        and(
          eq(mockExamAttempts.userId, userId),
          track ? eq(mockExamAttempts.track, track) : undefined,
        ),
      )
      .orderBy(desc(mockExamAttempts.startedAt))
      .limit(20),
  ]);

  return { exams, attempts };
}

/** Exam intro data: the exam plus the id of the user's resumable attempt, if any. */
export async function getExamIntro(userId: string, examId: string) {
  const [[exam], inProgress] = await Promise.all([
    db.select(examSummary).from(mockExams).where(eq(mockExams.id, examId)).limit(1),
    db.query.mockExamAttempts.findFirst({
      where: inProgressAttempt(userId, examId),
      columns: { id: true },
    }),
  ]);
  if (!exam) return null;
  return { exam, inProgressAttemptId: inProgress?.id ?? null };
}

function inProgressAttempt(userId: string, examId: string) {
  return and(
    eq(mockExamAttempts.userId, userId),
    eq(mockExamAttempts.examId, examId),
    eq(mockExamAttempts.status, "in_progress"),
  );
}

/**
 * The whole attempt, section snapshot included, for the exam runner.
 * The snapshot carries answer keys; NEVER ship it to a client raw.
 */
export async function getInProgressAttempt(userId: string, examId: string) {
  return db.query.mockExamAttempts.findFirst({ where: inProgressAttempt(userId, examId) });
}

/** A user's attempt with its immutable section snapshot, and the exam's live title. */
export async function getAttemptWithExam(userId: string, attemptId: string) {
  const [row] = await db
    .select({ attempt: mockExamAttempts, examTitleZh: mockExams.titleZh })
    .from(mockExamAttempts)
    .innerJoin(mockExams, eq(mockExamAttempts.examId, mockExams.id))
    .where(and(eq(mockExamAttempts.id, attemptId), eq(mockExamAttempts.userId, userId)))
    .limit(1);
  return row ?? null;
}
