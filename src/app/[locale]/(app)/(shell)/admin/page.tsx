import type { ReactNode } from "react";
import { MembershipCells } from "@/components/admin/MembershipCells";
import { EntryHeader } from "@/components/typography/EntryHeader";
import { SectionLabel } from "@/components/typography/SectionLabel";
import { Badge } from "@/components/ui/badge";
import { requireAdmin } from "@/lib/auth/session";
import { getDict } from "@/lib/i18n";
import type { Dictionary } from "@/lib/i18n/dictionaries";
import { fill } from "@/lib/i18n/fill";
import { resolveTier } from "@/lib/membership-core";
import { ADMIN_USER_LIST_LIMIT, listUsersForAdmin } from "@/lib/queries/admin";
import { cn } from "@/lib/utils";

// The user column stays pinned while the table scrolls sideways (it is wider
// than the shell's content column), so every cell keeps its identity in view.
// bg-card hides the cells sliding underneath; z-10 sits below the phone top
// bar (z-20) and bottom tabs (z-30).
const STICKY_CELL = "sticky left-0 z-10 bg-card";

function Th({ children, sticky = false }: { children: ReactNode; sticky?: boolean }) {
  return (
    <th
      className={cn(
        "px-4 py-3 text-[0.8125rem] font-medium whitespace-nowrap text-muted-foreground",
        sticky && STICKY_CELL,
      )}
    >
      {children}
    </th>
  );
}

/** A learner-local YYYY-MM-DD plus a glanceable "N days ago"; "—" when absent. */
function ActivityDay({ day, ago, t }: { day: string | null; ago: number | null; t: Dictionary }) {
  if (day === null || ago === null) return <span className="text-muted-foreground">—</span>;
  const relative =
    ago === 0 ? t.admin.today : ago === 1 ? t.admin.yesterday : fill(t.admin.daysAgo, { n: ago });
  return (
    <span className="whitespace-nowrap tabular-nums">
      <time dateTime={day}>{day}</time>
      <span className="text-muted-foreground"> · {relative}</span>
    </span>
  );
}

export default async function AdminPage() {
  await requireAdmin();
  const now = new Date();
  const [t, rows] = await Promise.all([getDict(), listUsersForAdmin(now)]);

  return (
    <div className="flex flex-col gap-8">
      <EntryHeader
        title={t.nav.admin}
        ipa={t.entry.adminIpa}
        pos={t.entry.adminPos}
        gloss={t.admin.subtitle}
      />

      <section className="flex flex-col gap-3">
        <SectionLabel as="h2">{t.admin.usersSection}</SectionLabel>
        <div className="overflow-x-auto rounded-xl border border-border bg-card">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border text-left">
                <Th sticky>{t.admin.colUser}</Th>
                <Th>{t.admin.colRole}</Th>
                <Th>{t.admin.colJoined}</Th>
                <Th>{t.admin.colLastStudied}</Th>
                <Th>{t.admin.colLastSeen}</Th>
                <Th>{t.admin.colActiveDays}</Th>
                <Th>{t.admin.colTier}</Th>
                <Th>{t.admin.colExpiry}</Th>
                <Th>{t.admin.colActions}</Th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const tier = resolveTier(
                  row.membershipTier
                    ? { tier: "premium", expiresAt: row.membershipExpiresAt }
                    : null,
                  now,
                );
                const expiresAt = row.membershipExpiresAt?.toISOString().slice(0, 10) ?? null;
                const { activity } = row;
                return (
                  <tr key={row.id} className="border-b border-border last:border-b-0">
                    <td className={cn("max-w-40 px-4 py-3 sm:max-w-56", STICKY_CELL)}>
                      <div className="truncate">{row.name}</div>
                      <div className="truncate text-xs text-muted-foreground">{row.email}</div>
                    </td>
                    <td className="px-4 py-3">
                      <Badge variant={row.role === "admin" ? "accent" : "default"}>
                        {row.role === "admin" ? t.admin.roleAdmin : t.admin.roleUser}
                      </Badge>
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap text-muted-foreground tabular-nums">
                      <time dateTime={activity.registeredDay}>{activity.registeredDay}</time>
                    </td>
                    <td className="px-4 py-3">
                      <ActivityDay
                        day={activity.lastActiveDay}
                        ago={activity.lastActiveAgo}
                        t={t}
                      />
                    </td>
                    <td className="px-4 py-3">
                      <ActivityDay day={activity.lastSeenDay} ago={activity.lastSeenAgo} t={t} />
                    </td>
                    <td className="px-4 py-3 tabular-nums">{activity.activeDays}</td>
                    {/* Keyed by the server snapshot: refreshed data that differs
                        (another admin's edit, an elapsed expiry) remounts the
                        cells and displaces their local state. */}
                    <MembershipCells
                      key={`${tier}:${expiresAt ?? ""}`}
                      userId={row.id}
                      tier={tier}
                      expiresAt={expiresAt}
                    />
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-muted-foreground">{t.admin.activityNote}</p>
        {rows.length >= ADMIN_USER_LIST_LIMIT ? (
          <p className="text-xs text-muted-foreground">{t.admin.capNote}</p>
        ) : null}
      </section>
    </div>
  );
}
