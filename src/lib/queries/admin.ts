import { desc, eq, sql } from "drizzle-orm";
import { activityFloor, summarizeUserActivity } from "../admin-activity-core";
import { db } from "../db";
import { activityDays, memberships, session, user, userSettings } from "../db/schema";

/** No pagination yet — the user count is small; the page notes the cap when hit. */
export const ADMIN_USER_LIST_LIMIT = 200;

/**
 * Admin-only read (the caller gates the actor via requireAdmin). One LEFT JOIN
 * instead of better-auth's listUsers: that API can't join memberships and
 * would cost a second query plus a merge.
 *
 * Activity comes from data that already exists, via correlated subqueries
 * that each hit an index (activity_days PK, session_userId_idx):
 * - last studied / days studied: `activity_days`, the streak table every
 *   learning action writes, in learner-local days.
 * - last visit: max(session.updated_at). better-auth bumps it at most once a
 *   day (session.updateAge), so it is accurate to about a day, and sign-out
 *   deletes the row — a signed-out user falls back to older sessions or none.
 */
export async function listUsersForAdmin(now: Date = new Date()) {
  const rows = await db
    .select({
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      createdAt: user.createdAt,
      membershipTier: memberships.tier,
      membershipExpiresAt: memberships.expiresAt,
      timeZone: userSettings.timeZone,
      lastActiveDay: sql<string | null>`(
        select max(${activityDays.day}) from ${activityDays}
        where ${activityDays.userId} = ${user.id}
      )`,
      recentActiveDays: sql<string[] | null>`(
        select array_agg(${activityDays.day}) from ${activityDays}
        where ${activityDays.userId} = ${user.id} and ${activityDays.day} >= ${activityFloor(now)}
      )`,
      // mapWith the column so drizzle decodes the tz-less timestamp exactly
      // as it does for session.updatedAt itself.
      lastSeenAt: sql<Date | null>`(
        select max(${session.updatedAt}) from ${session}
        where ${session.userId} = ${user.id}
      )`.mapWith(session.updatedAt),
    })
    .from(user)
    .leftJoin(memberships, eq(memberships.userId, user.id))
    .leftJoin(userSettings, eq(userSettings.userId, user.id))
    .orderBy(desc(user.createdAt))
    .limit(ADMIN_USER_LIST_LIMIT);

  return rows.map(({ timeZone, lastActiveDay, recentActiveDays, lastSeenAt, ...row }) => ({
    ...row,
    activity: summarizeUserActivity(
      { createdAt: row.createdAt, lastActiveDay, lastSeenAt, recentActiveDays, timeZone },
      now,
    ),
  }));
}
