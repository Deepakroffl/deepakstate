import { DateTime } from 'luxon';

export const CATEGORIES = ['ASSIGNMENT', 'FOLLOWUP', 'VISIT', 'ESCALATION', 'TEAM'];
export const DEFAULT_PREFS = {
  email: Object.fromEntries(CATEGORIES.map((c) => [c, true])),
  push: Object.fromEntries(CATEGORIES.map((c) => [c, true])),
  quietStart: '21:00',
  quietEnd: '08:00',
};

export function mergePrefs(p = {}) {
  return {
    email: { ...DEFAULT_PREFS.email, ...p.email },
    push: { ...DEFAULT_PREFS.push, ...p.push },
    quietStart: p.quietStart ?? DEFAULT_PREFS.quietStart,
    quietEnd: p.quietEnd ?? DEFAULT_PREFS.quietEnd,
  };
}

/** Earliest time email/push may go out, given quiet hours in the workspace timezone. */
export function afterQuietHours(now, prefs, zone) {
  const { quietStart, quietEnd } = prefs;
  if (!quietStart || !quietEnd || quietStart === quietEnd) return now;
  const local = DateTime.fromJSDate(now, { zone });
  const hm = local.toFormat('HH:mm');
  const quiet = quietStart < quietEnd ? hm >= quietStart && hm < quietEnd : hm >= quietStart || hm < quietEnd;
  if (!quiet) return now;
  const [hour, minute] = quietEnd.split(':').map(Number);
  let end = local.set({ hour, minute, second: 0, millisecond: 0 });
  if (end <= local) end = end.plus({ days: 1 });
  return end.toJSDate();
}

/**
 * Stores an in-app notification (always) and schedules email/push per preferences.
 * `dedupeKey` makes it idempotent. pg_notify is delivered only if the transaction commits.
 */
export async function notify(db, { workspaceId, userId, category, title, body, link = null, leadId = null, dedupeKey }) {
  const membership = await db.membership.findUnique({
    where: { workspaceId_userId: { workspaceId, userId } },
    include: { workspace: true },
  });
  if (!membership?.active) return false;
  const prefs = mergePrefs(membership.preferences);
  const key = `${dedupeKey}:${userId}`;
  const res = await db.notification.createMany({
    data: [{
      workspaceId, userId, category, title, body, link, leadId, dedupeKey: key,
      emailStatus: prefs.email[category] ? 'PENDING' : 'SKIPPED',
      pushStatus: prefs.push[category] ? 'PENDING' : 'SKIPPED',
      deliverAfter: afterQuietHours(new Date(), prefs, membership.workspace.timezone),
    }],
    skipDuplicates: true,
  });
  if (!res.count) return false;
  const row = await db.notification.findUnique({ where: { dedupeKey: key }, select: { id: true } });
  await db.$executeRaw`SELECT pg_notify('ds_notification', ${row.id})`;
  return true;
}

/** Project manager if active, otherwise every active owner and admin. */
export async function managersFor(db, project) {
  if (project.managerId) {
    const m = await db.membership.findFirst({ where: { workspaceId: project.workspaceId, userId: project.managerId, active: true, role: { not: 'AGENT' } } });
    if (m) return [m.userId];
  }
  const admins = await db.membership.findMany({ where: { workspaceId: project.workspaceId, active: true, role: { in: ['OWNER', 'ADMIN'] } } });
  return admins.map((a) => a.userId);
}
