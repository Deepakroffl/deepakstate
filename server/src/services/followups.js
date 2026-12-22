import { badRequest, conflict } from '../lib/errors.js';
import { notify } from './notify.js';
import { refreshNext, changeStage, STAGES } from './leads.js';

const MIN = 60_000;

export function reminderPlan(type, dueAt, workspace, now = new Date()) {
  const plan = type === 'SITE_VISIT'
    ? [['VISIT_24H', -24 * 60], ['VISIT_1H', -60]]
    : [['BEFORE_DUE', -workspace.reminderLeadMinutes]];
  plan.push(['DUE', 0], ['OVERDUE_ESCALATION', workspace.escalationMinutes]);
  return plan
    .map(([kind, offset]) => ({ kind, fireAt: new Date(dueAt.getTime() + offset * MIN) }))
    .filter((r) => r.fireAt > now);
}

/** Rebuilds pending reminders inside the same transaction as the task change. */
export async function syncReminders(tx, followUp, workspace) {
  await tx.reminder.updateMany({ where: { followUpId: followUp.id, status: 'PENDING' }, data: { status: 'CANCELLED' } });
  if (followUp.status !== 'SCHEDULED') return;
  for (const r of reminderPlan(followUp.type, followUp.dueAt, workspace)) {
    const key = { followUpId: followUp.id, kind: r.kind, dueSnapshot: followUp.dueAt };
    const existing = await tx.reminder.findUnique({ where: { followUpId_kind_dueSnapshot: key } });
    if (!existing) await tx.reminder.create({ data: { ...key, fireAt: r.fireAt } });
    else if (existing.status !== 'SENT') await tx.reminder.update({ where: { id: existing.id }, data: { status: 'PENDING', fireAt: r.fireAt } });
  }
}

const assertFuture = (dueAt) => {
  if (dueAt.getTime() < Date.now() - MIN) throw badRequest('Choose a time in the future.');
};

async function assertTaskAssignee(tx, lead, userId) {
  const m = await tx.membership.findFirst({ where: { workspaceId: lead.workspaceId, userId, active: true } });
  const project = await tx.project.findUnique({ where: { id: lead.projectId } });
  const ok = m && (userId === lead.assigneeId || m.role === 'OWNER' || m.role === 'ADMIN'
    || (m.role === 'MANAGER' && (project.managerId === userId || await tx.projectMember.findFirst({ where: { projectId: lead.projectId, userId } }))));
  if (!ok) throw badRequest('Assign the task to the lead owner, the project manager or an admin.');
}

async function announceVisit(tx, followUp, lead, workspace, title) {
  if (!followUp.assigneeId) return;
  const when = followUp.dueAt.toLocaleString('en-IN', { timeZone: workspace.timezone, dateStyle: 'medium', timeStyle: 'short' });
  await notify(tx, {
    workspaceId: lead.workspaceId, userId: followUp.assigneeId, category: 'VISIT', title,
    body: `${lead.name}: ${when}`, link: `/leads/${lead.id}`, leadId: lead.id,
    dedupeKey: `visit:${followUp.id}:${followUp.dueAt.toISOString()}:${title}`,
  });
}

export async function scheduleFollowUp(tx, lead, workspace, input, actorId) {
  if (lead.stage === 'WON' || lead.stage === 'LOST') throw conflict('LEAD_CLOSED', 'Reopen the lead before scheduling a follow-up.');
  if (lead.archivedAt) throw conflict('LEAD_ARCHIVED', 'Restore the lead before scheduling a follow-up.');
  assertFuture(input.dueAt);
  const assigneeId = input.assigneeId || lead.assigneeId || actorId;
  await assertTaskAssignee(tx, lead, assigneeId);
  const followUp = await tx.followUp.create({
    data: {
      workspaceId: lead.workspaceId, leadId: lead.id, projectId: lead.projectId, type: input.type,
      assigneeId, dueAt: input.dueAt, notes: input.notes || null, createdById: actorId,
      priority: input.priority ?? (input.type === 'SITE_VISIT' ? 'HIGH' : 'MEDIUM'),
    },
  });
  await syncReminders(tx, followUp, workspace);
  await tx.activity.create({
    data: { leadId: lead.id, actorId, type: 'FOLLOWUP_SCHEDULED', data: { followUpId: followUp.id, taskType: input.type, dueAt: input.dueAt, notes: input.notes || null } },
  });
  if (input.type === 'SITE_VISIT') {
    const fresh = await tx.lead.findUnique({ where: { id: lead.id } });
    if (STAGES.indexOf(fresh.stage) < STAGES.indexOf('VISIT_SCHEDULED') || fresh.stage === 'NURTURE') {
      await changeStage(tx, fresh, 'VISIT_SCHEDULED', { actorId });
    }
    await tx.lead.update({ where: { id: lead.id }, data: { priority: 'HIGH', visitScheduledAt: fresh.visitScheduledAt ?? new Date() } });
    await announceVisit(tx, followUp, lead, workspace, 'Site visit scheduled');
  }
  await refreshNext(tx, lead.id);
  return followUp;
}

export async function lockFollowUp(tx, id) {
  await tx.$queryRaw`SELECT id FROM "FollowUp" WHERE id = ${id} FOR UPDATE`;
  return tx.followUp.findUnique({ where: { id }, include: { lead: true } });
}

const assertOpen = (f) => {
  if (f.status !== 'SCHEDULED') throw conflict('TASK_CLOSED', 'This follow-up is already completed or cancelled.');
};

export async function updateFollowUp(tx, id, workspace, patch, actorId) {
  const current = await lockFollowUp(tx, id);
  assertOpen(current);
  if (patch.dueAt) assertFuture(patch.dueAt);
  if (patch.assigneeId) await assertTaskAssignee(tx, current.lead, patch.assigneeId);
  const updated = await tx.followUp.update({ where: { id }, data: patch });
  const moved = updated.dueAt.getTime() !== current.dueAt.getTime();
  if (moved || patch.type) await syncReminders(tx, updated, workspace);
  await tx.activity.create({
    data: { leadId: current.leadId, actorId, type: 'FOLLOWUP_UPDATED', data: { followUpId: id, taskType: updated.type, fromDueAt: current.dueAt, dueAt: updated.dueAt } },
  });
  if (moved && updated.type === 'SITE_VISIT') await announceVisit(tx, updated, current.lead, workspace, 'Site visit rescheduled');
  await refreshNext(tx, current.leadId);
  return updated;
}

export async function closeFollowUp(tx, id, workspace, { status, outcome, next }, actorId) {
  const current = await lockFollowUp(tx, id);
  assertOpen(current);
  const updated = await tx.followUp.update({
    where: { id }, data: { status, outcome: outcome || null, completedAt: status === 'COMPLETED' ? new Date() : null },
  });
  await syncReminders(tx, updated, workspace);
  await tx.activity.create({
    data: { leadId: current.leadId, actorId, type: `FOLLOWUP_${status}`, data: { followUpId: id, taskType: current.type, outcome: outcome || null } },
  });
  let lead = current.lead;
  if (status === 'COMPLETED' && current.type === 'SITE_VISIT') {
    if (STAGES.indexOf(lead.stage) < STAGES.indexOf('VISIT_COMPLETED')) lead = await changeStage(tx, lead, 'VISIT_COMPLETED', { actorId });
    lead = await tx.lead.update({ where: { id: lead.id }, data: { visitCompletedAt: lead.visitCompletedAt ?? new Date() } });
  }
  await refreshNext(tx, current.leadId);
  const nextTask = next ? await scheduleFollowUp(tx, await tx.lead.findUnique({ where: { id: current.leadId } }), workspace, next, actorId) : null;
  return { followUp: updated, next: nextTask };
}
