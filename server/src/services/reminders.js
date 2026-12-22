import { prisma } from '../db.js';
import { notify, managersFor } from './notify.js';
import { lockFollowUp } from './followups.js';

const TITLES = {
  VISIT_24H: ['VISIT', 'Site visit in 24 hours'],
  VISIT_1H: ['VISIT', 'Site visit in 1 hour'],
  BEFORE_DUE: ['FOLLOWUP', 'Follow-up coming up'],
  DUE: ['FOLLOWUP', 'Follow-up due now'],
  OVERDUE_ESCALATION: ['ESCALATION', 'Overdue follow-up'],
};

export function dueReminderIds(now = new Date(), take = 500) {
  return prisma.reminder
    .findMany({ where: { status: 'PENDING', fireAt: { lte: now } }, orderBy: { fireAt: 'asc' }, take, select: { id: true } })
    .then((r) => r.map((x) => x.id));
}

/**
 * Delivers one reminder exactly once. Safe to retry and to run concurrently: the follow-up row is
 * locked, then status and due time are re-checked, and the notification has a unique dedupe key.
 */
export function fireReminder(id, now = new Date()) {
  return prisma.$transaction(async (tx) => {
    const ref = await tx.reminder.findUnique({ where: { id } });
    if (!ref) return 'missing';
    const task = await lockFollowUp(tx, ref.followUpId);
    const reminder = await tx.reminder.findUnique({ where: { id } });
    if (reminder.status !== 'PENDING') return 'already-handled';
    if (reminder.fireAt > now) return 'not-due';
    const early = ['VISIT_24H', 'VISIT_1H', 'BEFORE_DUE'].includes(reminder.kind);
    const stale = task.status !== 'SCHEDULED'
      || task.dueAt.getTime() !== reminder.dueSnapshot.getTime()
      || task.lead.archivedAt
      || (early && now >= task.dueAt);
    if (stale) {
      await tx.reminder.update({ where: { id }, data: { status: 'CANCELLED' } });
      return 'stale';
    }
    const project = await tx.project.findUnique({ where: { id: task.projectId } });
    const workspace = await tx.workspace.findUnique({ where: { id: task.workspaceId } });
    const [category, title] = TITLES[reminder.kind];
    // If the assignee has since been removed, the managers hear about it instead of nobody.
    const assignee = task.assigneeId && await tx.membership.findFirst({ where: { workspaceId: task.workspaceId, userId: task.assigneeId, active: true } });
    const recipients = reminder.kind === 'OVERDUE_ESCALATION' || !assignee
      ? await managersFor(tx, project)
      : [task.assigneeId];
    const when = task.dueAt.toLocaleString('en-IN', { timeZone: workspace.timezone, dateStyle: 'medium', timeStyle: 'short' });
    for (const userId of recipients) {
      await notify(tx, {
        workspaceId: task.workspaceId, userId, category, title,
        body: `${task.type.replace('_', ' ').toLowerCase()} with ${task.lead.name} (${project.name}), due ${when}.`,
        link: `/leads/${task.leadId}`, leadId: task.leadId,
        dedupeKey: `reminder:${task.id}:${reminder.kind}:${reminder.dueSnapshot.toISOString()}`,
      });
    }
    await tx.reminder.update({ where: { id }, data: { status: 'SENT', sentAt: now } });
    return 'sent';
  });
}

export async function processDueReminders(now = new Date()) {
  const results = [];
  for (const id of await dueReminderIds(now)) results.push(await fireReminder(id, now));
  return results;
}
