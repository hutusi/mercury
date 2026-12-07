/**
 * Pure activity summary for the admin user list, kept free of DB imports so
 * it can be unit-tested under Bun. Every day is rendered in the learner's own
 * timezone — the same convention `activity_days.day` is written in — so the
 * admin's own clock never shifts a learner's "today".
 */
import { calendarDay, DEFAULT_TIME_ZONE, shiftCalendarDay } from "./streak-core";

/** "Days studied" counts the learner-local window [today − 29, today]. */
export const ACTIVE_WINDOW_DAYS = 30;

/**
 * Lower bound for the SQL prefilter on `activity_days.day`. Learner-local
 * today is within ±1 day of UTC today for every real timezone (UTC−12…+14),
 * so the window start is never earlier than UTC today − 30; the exact
 * per-learner window is applied in `summarizeUserActivity`.
 */
export function activityFloor(now: Date): string {
  return shiftCalendarDay(calendarDay(now, "UTC"), -ACTIVE_WINDOW_DAYS);
}

/** Whole calendar days from `from` to `to` (both YYYY-MM-DD); DST-free. */
export function daysBetween(from: string, to: string): number {
  const utc = (day: string) => {
    const [year, month, date] = day.split("-").map(Number);
    return Date.UTC(year, month - 1, date);
  };
  return Math.round((utc(to) - utc(from)) / 86_400_000);
}

export interface RawUserActivity {
  createdAt: Date;
  /** max(activity_days.day), learner-local. */
  lastActiveDay: string | null;
  /** max(session.updated_at) — see listUsersForAdmin for its precision. */
  lastSeenAt: Date | null;
  /** activity_days.day values at or after `activityFloor(now)`. */
  recentActiveDays: string[] | null;
  /** user_settings.time_zone; null when the user has no settings row yet. */
  timeZone: string | null;
}

export interface UserActivitySummary {
  registeredDay: string;
  lastActiveDay: string | null;
  /** Days since lastActiveDay in the learner's today; 0 = today. */
  lastActiveAgo: number | null;
  lastSeenDay: string | null;
  lastSeenAgo: number | null;
  /** Distinct learner-local days with activity in the last ACTIVE_WINDOW_DAYS. */
  activeDays: number;
}

export function summarizeUserActivity(raw: RawUserActivity, now: Date): UserActivitySummary {
  const timeZone = raw.timeZone ?? DEFAULT_TIME_ZONE;
  const today = calendarDay(now, timeZone);
  // Clamp: a later timezone change can leave a recorded day "ahead" of today.
  const ago = (day: string) => Math.max(0, daysBetween(day, today));
  const windowStart = shiftCalendarDay(today, -(ACTIVE_WINDOW_DAYS - 1));
  const lastSeenDay = raw.lastSeenAt ? calendarDay(raw.lastSeenAt, timeZone) : null;

  return {
    registeredDay: calendarDay(raw.createdAt, timeZone),
    lastActiveDay: raw.lastActiveDay,
    lastActiveAgo: raw.lastActiveDay ? ago(raw.lastActiveDay) : null,
    lastSeenDay,
    lastSeenAgo: lastSeenDay ? ago(lastSeenDay) : null,
    activeDays: new Set(
      (raw.recentActiveDays ?? []).filter((day) => day >= windowStart && day <= today),
    ).size,
  };
}
