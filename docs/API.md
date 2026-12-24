# HTTP API (v1)

The `/api/v1` surface exists for native clients (the iOS app); the web app keeps using server
actions and RSC reads. Both go through the same service (`src/lib/services/`) and query
(`src/lib/queries/`) layers, so behavior cannot drift between clients. The machine-readable
contract is [docs/api/openapi.yaml](api/openapi.yaml) (OpenAPI 3.1 — consumable by
`swift-openapi-generator`); a bun test (`src/lib/api/openapi-coverage.test.ts`) fails the build
when routes and spec drift apart. Decision record: [ADR 0010](adr/0010-http-api-v1-bearer-auth.md).

## Authentication

Sessions are better-auth DB sessions exposed as bearer tokens via the `bearer` plugin:

1. `POST /api/auth/sign-up/email` (`{name, email, password}`) or
   `POST /api/auth/sign-in/email` (`{email, password}`).
2. Read the **`set-auth-token`** response header and store it (iOS: Keychain).
3. Send `Authorization: Bearer <token>` on every request.
4. `POST /api/auth/sign-out` (with the header) revokes the session; on any 401, purge the token
   and re-authenticate.

Sessions live 30 days, sliding daily on use (`session.expiresIn` / `updateAge` in
`src/lib/auth/auth.ts`). Tokens are opaque and revocable — no JWT key management.

**Email verification is soft** ([ADR 0028](adr/0028-soft-email-verification.md)): sign-up
always returns a token + `set-auth-token` in every environment. When `RESEND_API_KEY` is
configured a verification email is also sent, and unverified users should see a persistent
verify nudge (the web app renders a banner). Native clients re-send via
`POST /api/auth/send-verification-email` (`{email, callbackURL}`) with the session's own email —
a mismatched email is 400 `EMAIL_MISMATCH`, an already-verified account is 400
`EMAIL_ALREADY_VERIFIED` (treat as success), and the endpoint is rate-limited 3/60s. The only
verification-gated operation is `POST /api/auth/link-social`, which returns 403
`EMAIL_NOT_VERIFIED` for unverified sessions.

**Clients must not store cookies** (`httpShouldSetCookies = false` on iOS). better-auth also sets
a session cookie on sign-in; a client that replays it _without_ an `Origin` header trips the CSRF
check (`MISSING_OR_NULL_ORIGIN`) on later auth POSTs. Pure-bearer clients skip that code path
entirely — the e2e helper (`e2e/api-helpers.ts`) proves the flow works cookie-free.

**Premium interest is web-only**: the 预约开通 demand capture on `/premium` has no v1
route yet — native clients hitting `429 chat_limit_reached` / `ai_grading_limit_reached`
have no equivalent signal until billing lands.

**Social sign-in is web-only** ([ADR 0026](adr/0026-social-signin-google-github.md)): the
Google/GitHub buttons use the browser redirect flow, which has no bearer story. The native path —
`POST /api/auth/sign-in/social` with a provider-issued `idToken` returning `set-auth-token` — is
future work and intentionally not in the OpenAPI contract yet.

## Conventions

- **Errors** are always `{"error": {"code", "message", "details?"}}`. `code` is the contract;
  `message` is English debug text (clients own user-facing copy). Codes: `unauthorized` (401),
  `onboarding_required` / `integrity` / `premium_required` (403 — the latter live since the book
  tutor chat, [ADR 0025](adr/0025-membership-roles-and-tiers.md) /
  [ADR 0030](adr/0030-book-tutor-chat-premium-gated.md)), `not_found` (404),
  conflicts such as
  `quiz_answer_conflict` / `grading_in_progress` / `chat_in_progress` /
  `book_chat_in_progress` / `book_chat_claim_superseded` (409), expiry such as
  `quiz_session_expired` / `mistake_session_stale` (410),
  `validation_failed` (422, zod issues in `details`), `invalid_json` (400),
  `chat_limit_reached` / `ai_grading_limit_reached` / `book_chat_limit_reached` (429),
  `ai_unavailable` (503), `internal` (500).
- **Locale**: responses are bilingual _data_ (`title` + `titleZh`, explanations in zh) — there is
  no `Accept-Language` handling; the client owns its UI strings.
- **Dates** are ISO 8601 strings; **exam deadlines** are epoch-ms (see below).
- **Onboarding**: onboarding-gated endpoints return `403 onboarding_required` until
  `PUT /api/v1/me/settings` atomically creates settings plus the learner profile. Send
  `{track, timeZone, goal?}` — `track` becomes the profile's `goalTrack`; `timeZone` is an IANA
  identifier and defaults to `Asia/Shanghai` when omitted. The gate is completed onboarding —
  `settings.onboardedAt` (written only by the PUT) plus a profile `goalTrack`; piecemeal
  PATCHes cannot synthesize it. `goalTrack` can later change (via `PATCH /me/profile`) but
  never clear — sending `goalTrack: null` is a 422 — and changing it resets `targetScore`
  and `examDate` unless the same patch supplies them (score scales are track-specific).
- **Track filtering**: the track is a content attribute, not an app mode. List endpoints
  (reading, listening, writing, speaking, mistakes, vocab overview/study-queue, exams) accept
  `?track=` — absent defaults to the goal track, `all` lifts the filter (exams use
  `toeic|ielts|all`, defaulting to `all` for a business goal), anything else is a 422.
  `POST /vocab/quiz` accepts a concrete track only (sessions are single-track by design).
  List rows include their `track` so mixed `all` responses stay unambiguous.
- **Settings**: `PATCH /api/v1/me/settings` partially updates `remindersEnabled` and/or
  `timeZone`. Both verbs and `GET /api/v1/me` return the same `Settings` shape (`timeZone`,
  `dailyGoal`, `remindersEnabled`, `onboardedAt` — the former `activeTrack` field is gone;
  read `goalTrack` from `GET /me/profile`, and `GET /dashboard` returns `goalTrack` instead
  of `track`).
- **Role and membership**: `GET /api/v1/me` also returns `user.role` (`user`/`admin`) and
  `membership: {tier, expiresAt}` (`free`/`premium`; `expiresAt` non-null only for premium with
  an expiry). Premium raises the tutor-chat and AI-grading daily limits — clients should read
  the effective numbers from the endpoints that report them, never hardcode tier quotas.
- No pagination — list sizes mirror the web's fixed limits (history 20, recents 5,
  past submissions 10, chat thread 50).

## Learner profile and daily plan

- `GET/PATCH /api/v1/me/profile` — goals (`goalTrack`, `targetScore`, `examDate`,
  `dailyMinutes`, `selfRatedLevel`) are client-writable; `skillEstimates` and `coachMemo` are
  **server-owned** (computed from practice/exam/AI signals — [ADR 0012](adr/0012-learner-model-and-ai-memory.md))
  and silently ignored if sent. Users without a profile row get the same shape with defaults —
  never branch on null.
- **`targetScore` encoding**: TOEIC is the raw 10–990 score; **IELTS is band×10** (`65` = band
  6.5) because the column is an integer — divide by 10 for display when `goalTrack === "ielts"`.
- `GET /api/v1/plan` — today's route (今日计划: due vocab → mistakes → continue the current book
  → weakest skill → writing/speaking cadence → mock-exam checkpoint), fitted to `dailyMinutes`
  and frozen for the learner-local day ([ADR 0033](adr/0033-persistent-daily-route.md)).
  `stops` lists every stop with `status` (`done` / `current` / `open` / `skipped`), `progress`
  (`count` — e.g. 2/5 cards, `score` — e.g. 2/3 correct, or `exam` — section 2/3) and
  `started`; `summary` gives done/total and remaining minutes. `items` keeps its original
  meaning — what is still left today — so older clients keep working. Only work on the stop's
  exact item counts (free practice elsewhere doesn't). Editing the goal regenerates the stops not
  yet done, skipped, or begun (`revision` increments). `href` values are unlocalized web paths;
  native clients should map `kind`/`refId` to their own screens.
- `POST /api/v1/plan/skips` `{day, key, skipped}` skips or restores a stop and returns the plan;
  `day` is the plan's `generatedFor` — once the learner's day has rolled over it's
  `409 plan_day_changed` (reload the plan).

## Book reading

Extensive reading — curated public-domain books with pre-generated recall questions
([ADR 0024](adr/0024-book-reading-pregenerated-recall.md)).

- `GET /api/v1/books` — the library. **Track-agnostic**: no track filter; difficulty is a CEFR
  level plus genre tags. Includes per-book `completedChapters`.
- `GET /api/v1/books/{bookId}` — chapter list with `completed`/`locked`/`best`. Chapters unlock
  sequentially: submitting chapter N's quiz (any score) unlocks N+1 — completion-gated, not
  mastery-gated.
- `GET /api/v1/books/{bookId}/chapters/{chapterId}` — the sanitized reader payload: prose
  sections with optional check-in questions plus the end-of-chapter quiz, never any
  `correctIndex`/`explanationZh`. `409 chapter_locked` while the previous chapter's quiz is
  unsubmitted (the lock is server-enforced).
- `POST …/chapters/{chapterId}/check-ins` `{questionId, chosenIndex}` — stateless reveal for one
  check-in after the learner commits an answer. Nothing is recorded (no mistakes, no streak);
  quiz question ids 404 here, so the endpoint cannot be used as a quiz answer oracle.
- `POST …/chapters/{chapterId}/quiz-attempts` `{requestId, answers, durationSeconds}` —
  server-graded recall quiz, idempotent by `requestId` like exercise attempts
  (`409 book_quiz_request_conflict` when a request id is reused with different answers).
- **Contract additions clients must tolerate**: `PlanItem.kind` gains `book_chapter` (reason
  `continueBook`); the mistakes list and `POST /api/v1/mistakes/retest` gain kind `book_quiz`,
  whose `refId` is a **chapter id** and whose source has no track.

### Book tutor chat (premium)

One rolling thread per (user, book) — the premium in-reader coach
([ADR 0030](adr/0030-book-tutor-chat-premium-gated.md)); the first premium-gated operation.

- `GET /api/v1/books/{bookId}/chat/messages` — the thread tail (up to 50, each message stamped
  with its `chapterId`) plus `enabled` (AI configured?), `entitled` (premium?), `dailyLimit`,
  and `remainingToday`. Never premium-gated: `entitled: false` is data, and a downgraded user
  keeps read access to their own history. Render no composer unless `enabled && entitled`.
- `POST /api/v1/books/{bookId}/chat/messages` `{chapterId, content}` — one non-streaming
  round-trip like the main tutor. Free tier gets `403 premium_required`; a locked chapter gets
  `409 chapter_locked`; single-flight per (user, book) (`409 book_chat_in_progress`); the cap is
  per user **per book** per learner-local day (`429 book_chat_limit_reached`,
  `MERCURY_BOOK_CHAT_DAILY_LIMIT`, default 50 — read `dailyLimit`/`remainingToday` from GET).
  `503 ai_unavailable` as for the main tutor. The tutor's context is spoiler-safe server-side: prior chapters
  as summaries, the current chapter's prose, never later chapters or any answer keys.

## Vocabulary SRS

- `GET /api/v1/vocab/study-queue` cards include `srs` (`easeFactor`, `intervalDays`,
  `repetitions`, `lapses`) so clients that want to surface scheduler state can do so with
  the same deterministic SM-2 rules (new cards carry the fresh-card state) — the web UI
  previews each grade's next interval this way.
- `POST /api/v1/vocab/grade` returns `{reviewId, grade, replayed, intervalDays, srs}` — the
  post-review state, so a lapsed ("Forgot") card re-shown in the same session has accurate
  state without refetching the queue. Send an optional `requestId` (UUID) per card
  presentation ([ADR 0031](adr/0031-idempotent-flashcard-grades.md)): a retry after a lost
  response replays the stored review (`replayed: true`, `grade` = the original grade, which
  is the one to act on) instead of advancing the card twice; reusing an id for another word
  is `409 grade_request_conflict`.
- `POST /api/v1/vocab/reviews/{reviewId}/undo` reverts a grade: the card returns to its
  pre-review state (or, if that review created it, the word becomes unseen again). Only the
  card's latest review, within 10 minutes — otherwise `409 undo_superseded`, `410 undo_expired`,
  or `409 undo_unavailable` for reviews logged before snapshots existed. The streak is untouched.

## Vocabulary quiz integrity

The server-owned session model is recorded in
[ADR 0015](adr/0015-server-owned-vocabulary-quiz-sessions.md).

- `POST /api/v1/vocab/quiz` creates a 30-minute server-owned session. Questions and options use
  opaque ids; no content id or equality relationship reveals the answer. Every issued question
  has 2–4 unique visible option labels; questions without a viable distractor are omitted.
- `POST /api/v1/vocab/quiz/{sessionId}/answers` accepts one `{questionId, optionId}` and returns
  `{correct, correctOptionId, completed, score?, total?}`. Repeating the identical answer is
  idempotent; changing it returns `409 quiz_answer_conflict`; expired sessions return `410
quiz_session_expired`.
- `POST /api/v1/mistakes/vocab-retest` `{wordId}` creates the same kind of one-question session,
  but only for an active mistake. The session snapshots that mistake generation; if the learner
  makes a newer mistake before answering, the old session returns `410 mistake_session_stale`
  instead of clearing the newer mistake. Submit it through the shared answers route.

## Tutor chat

- `GET /api/v1/tutor/messages` — the rolling thread (single per user, chronological tail of 50),
  plus `enabled` (AI configured?), `dailyLimit`, and `remainingToday`.
- `POST /api/v1/tutor/messages` `{content}` — one non-streaming round-trip
  ([ADR 0013](adr/0013-tutor-chat-single-thread-non-streaming.md)); the user message and reply
  persist atomically, so a failed call stores nothing and consumes no quota. One call may be in
  flight per user (`409 chat_in_progress`); the learner-local cap is exact under concurrency (`429
chat_limit_reached`). The cap is membership-tier-dependent ([ADR 0025](adr/0025-membership-roles-and-tiers.md)):
  `MERCURY_CHAT_DAILY_LIMIT` (default 30) for free, `MERCURY_CHAT_DAILY_LIMIT_PREMIUM` (default 100) for premium — always read `dailyLimit`/`remainingToday` from GET, never assume a constant.
  `503 ai_unavailable` when no provider is configured **or a configured one failed this time**:
  check `enabled` from GET before showing a composer, and when it is `true` treat the 503 as
  retryable (keep the message, let the learner send again).

## Exam timing model

All timing is server-issued (see [ADR 0005](adr/0005-server-issued-exam-deadlines.md)):

- `POST /api/v1/exams/{examId}/attempts` (idempotent) stamps section 1's
  `{startedAt, expiresAt}` and freezes the exam sections on the attempt; each section submit
  stamps the next section's deadline. Later content edits cannot change an active or historical
  attempt.
- Deadlines are **epoch-ms**; every exam response includes `serverTime` — compute
  `remaining = expiresAt - serverTime` and count down locally instead of trusting the device
  clock.
- Autosaves (`PATCH …/answers`) and submits accept answers up to `expiresAt` + a 30s grace
  window; anything later, or for questions outside the current section, is silently dropped.
- An in-progress attempt resource only ever contains sanitized questions (no
  `correctIndex`/`explanationZh`). The keyed `review` appears on the resource strictly after
  completion.
- `POST /api/v1/exams/attempts/{attemptId}/abandon` is owner-scoped and idempotent. It releases
  the exam for a fresh attempt; abandoned resources expose metadata only, never saved answers or
  review keys. A completed attempt returns `409 attempt_not_abandonable`.

## AI degradation contract

Writing/speaking submissions try AI grading and **never fail because of it**
([ADR 0006](adr/0006-ai-structured-output-and-degradation.md)): on any AI failure the submission
persists with `status: "self_assessed"` and `feedback: null`, and the submission detail carries a
`selfAssess: {modelAnswer, checklist}` payload plus `canRetryAi`. `POST …/retry-feedback` re-grades
(claim-guarded, so concurrent retries cannot both call the provider) and returns `503
ai_unavailable` when grading is still impossible. Every submit and retry body requires a UUID
`requestId`: replaying the same request/input returns its original result; reusing it for different
input returns `409 grading_request_conflict`, and a live duplicate returns `409
grading_in_progress`. Writing and speaking share one pool of paid provider calls per learner-local
day; **exhausting it never fails a submit** — the submission degrades to `self_assessed` with
`degradeReason: "quota"` (the learner's work is always persisted), and only `…/retry-feedback`
rejects with `429 ai_grading_limit_reached`. The pool is membership-tier-dependent
([ADR 0025](adr/0025-membership-roles-and-tiers.md)): `MERCURY_AI_GRADING_DAILY_LIMIT` (default 10)
for free, `MERCURY_AI_GRADING_DAILY_LIMIT_PREMIUM` (default 30) for premium. Keyless
self-assessment does not consume that budget. Speaking clients run speech-to-text **on-device** (SFSpeechRecognizer /
AVSpeechSynthesizer for TTS) and POST the transcript — the server never accepts uploaded audio.

Listening audio follows the same degradation shape
([ADR 0021](adr/0021-pregenerated-listening-audio.md),
[0022](adr/0022-listening-audio-on-vercel-blob.md)): `GET /api/v1/listening/{exerciseId}` returns a
nullable `audioUrl` — normally an absolute Vercel Blob URL (origin-relative only in environments
without a configured audio base). Treat it as an opaque URL: immutable per URL (the path embeds a
content hash) and served with year-long cache headers, so cache aggressively. Play it when present;
when it is `null` or the fetch/decode fails, fall back to speaking `script` line-by-line with
on-device TTS (AVSpeechSynthesizer). The script always ships regardless, and doubles as the
post-submit transcript. The same contract covers mock-exam attempts (each sanitized listening
group carries its own nullable `audioUrl` next to `script`) and study-queue cards (`audioUrl` is
the headword pronunciation; example sentences are always spoken on-device —
[ADR 0023](adr/0023-exam-and-headword-audio.md)).

## Odds and ends

- `POST /api/v1/exercises/{kind}/{exerciseId}/attempts` grades a reading/listening MCQ attempt and
  now requires a client UUID `requestId` (same idempotency model as the AI graders, [ADR 0018](adr/0018-idempotent-ai-grading-budget.md), but with no budget). Replaying the same id with the same
  answers returns the original grade without recording a second attempt or double-counting mistakes;
  reusing it for different answers returns `409 exercise_request_conflict`.
- Streaks, daily plans, reminders, and daily AI quotas use `Settings.timeZone`. Send an IANA
  identifier detected on-device and display server-reported day/quota state; do not recompute it
  with a different timezone client-side.
- `/api/v1` has no rate limiting yet (better-auth's limiter covers `/api/auth/*` only) — noted as
  future work in ADR 0010.

## Quickstart (curl)

```bash
BASE=http://localhost:3000
TOKEN=$(curl -si $BASE/api/auth/sign-up/email -H 'content-type: application/json' \
  -d '{"name":"Dev","email":"dev@example.com","password":"password123"}' \
  | awk 'tolower($1)=="set-auth-token:" {print $2}' | tr -d '\r')
AUTH="Authorization: Bearer $TOKEN"

curl -s $BASE/api/v1/me -H "$AUTH"                            # settings: null
curl -s -X PUT $BASE/api/v1/me/settings -H "$AUTH" \
  -H 'content-type: application/json' \
  -d '{"track":"toeic","timeZone":"Asia/Shanghai"}'       # onboard
curl -s $BASE/api/v1/dashboard -H "$AUTH"                     # streak, due counts
```
