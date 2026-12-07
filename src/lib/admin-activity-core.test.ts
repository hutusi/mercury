import { describe, expect, test } from "bun:test";
import {
  ACTIVE_WINDOW_DAYS,
  activityFloor,
  daysBetween,
  summarizeUserActivity,
  type RawUserActivity,
} from "./admin-activity-core";
import { calendarDay, shiftCalendarDay } from "./streak-core";

// 18:00 UTC on Dec 7 = 02:00 Dec 8 in Shanghai: the boundary where a UTC
// server clock and the learner's calendar disagree.
const now = new Date("2026-12-07T18:00:00.000Z");

const raw = (overrides: Partial<RawUserActivity> = {}): RawUserActivity => ({
  createdAt: new Date("2026-11-01T02:00:00.000Z"),
  lastActiveDay: null,
  lastSeenAt: null,
  recentActiveDays: null,
  timeZone: "Asia/Shanghai",
  ...overrides,
});

describe("daysBetween", () => {
  test("counts calendar days across month and year ends", () => {
    expect(daysBetween("2026-12-07", "2026-12-07")).toBe(0);
    expect(daysBetween("2026-11-30", "2026-12-01")).toBe(1);
    expect(daysBetween("2026-12-31", "2027-01-01")).toBe(1);
    expect(daysBetween("2026-02-28", "2026-03-01")).toBe(1);
    expect(daysBetween("2026-12-08", "2026-12-07")).toBe(-1);
  });

  test("is unaffected by DST transitions", () => {
    expect(daysBetween("2026-03-07", "2026-03-09")).toBe(2);
    expect(daysBetween("2026-10-31", "2026-11-02")).toBe(2);
  });
});

describe("activityFloor", () => {
  test("starts no later than the window of any real timezone", () => {
    const floor = activityFloor(now);
    for (const timeZone of ["Pacific/Kiritimati", "Etc/GMT+12", "Asia/Shanghai", "UTC"]) {
      const windowStart = shiftCalendarDay(calendarDay(now, timeZone), -(ACTIVE_WINDOW_DAYS - 1));
      expect(floor <= windowStart).toBe(true);
    }
  });
});

describe("summarizeUserActivity", () => {
  test("a user with no activity or sessions", () => {
    expect(summarizeUserActivity(raw(), now)).toEqual({
      registeredDay: "2026-11-01",
      lastActiveDay: null,
      lastActiveAgo: null,
      lastSeenDay: null,
      lastSeenAgo: null,
      activeDays: 0,
    });
  });

  test("relative days are measured against the learner's today, not UTC", () => {
    const summary = summarizeUserActivity(
      raw({ lastActiveDay: "2026-12-07", lastSeenAt: new Date("2026-12-07T17:00:00.000Z") }),
      now,
    );
    // Learner today is 12-08 in Shanghai; 17:00Z on 12-07 is 01:00 12-08 there.
    expect(summary.lastActiveAgo).toBe(1);
    expect(summary.lastSeenDay).toBe("2026-12-08");
    expect(summary.lastSeenAgo).toBe(0);
  });

  test("falls back to the default timezone without a settings row", () => {
    const summary = summarizeUserActivity(
      raw({ timeZone: null, lastActiveDay: "2026-12-08" }),
      now,
    );
    expect(summary.lastActiveAgo).toBe(0);
  });

  test("the window covers exactly the last 30 learner-local days", () => {
    // Learner today (Shanghai) is 12-08: 11-09 is 29 days back, 11-08 is 30.
    const summary = summarizeUserActivity(
      raw({
        recentActiveDays: ["2026-11-07", "2026-11-08", "2026-11-09", "2026-12-01", "2026-12-08"],
      }),
      now,
    );
    expect(summary.activeDays).toBe(3);
  });

  test("a day ahead of the learner's today clamps to 0 and stays out of the window", () => {
    const summary = summarizeUserActivity(
      raw({ timeZone: "UTC", lastActiveDay: "2026-12-08", recentActiveDays: ["2026-12-08"] }),
      now,
    );
    expect(summary.lastActiveAgo).toBe(0);
    expect(summary.activeDays).toBe(0);
  });

  test("registered day is rendered in the learner's timezone", () => {
    const summary = summarizeUserActivity(
      raw({ createdAt: new Date("2026-11-30T20:00:00.000Z") }),
      now,
    );
    expect(summary.registeredDay).toBe("2026-12-01");
  });
});
