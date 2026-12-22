import { randomUUID } from 'node:crypto';
import { conflict, badRequest } from '../lib/errors.js';
import { managersFor, notify } from './notify.js';

export const CLOSED_STAGES = ['WON', 'LOST'];

/** Row lock that serialises lead intake and assignment per project. Call inside a transaction. */
export async function lockProject(tx, projectId) {
  await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${projectId} FOR UPDATE`;
  return tx.project.findUnique({ where: { id: projectId } });
}

/** Least-loaded eligible member; ties go to whoever was assigned longest ago. */
export async function pickAssignee(tx, project) {
  const rows = await tx.$queryRaw`
    SELECT pm.id, pm."userId", COUNT(l.id)::int AS open
    FROM "ProjectMember" pm
    JOIN "Membership" m ON m."userId" = pm."userId" AND m."workspaceId" = ${project.workspaceId} AND m.active
    LEFT JOIN "Lead" l ON l."assigneeId" = pm."userId" AND l."projectId" = pm."projectId"
      AND l.stage NOT IN ('WON','LOST') AND l."archivedAt" IS NULL
    WHERE pm."projectId" = ${project.id} AND pm."receivesLeads"
    GROUP BY pm.id
    HAVING ${project.capacity}::int IS NULL OR COUNT(l.id) < ${project.capacity}::int
    ORDER BY COUNT(l.id), pm."lastAssignedSeq", pm."createdAt", pm.id
    LIMIT 1`;
  if (!rows.length) return null;
  const { assignCounter } = await tx.project.update({
    where: { id: project.id }, data: { assignCounter: { increment: 1 } }, select: { assignCounter: true },
  });
  await tx.projectMember.update({ where: { id: rows[0].id }, data: { lastAssignedSeq: assignCounter } });
  return rows[0].userId;
}

export async function assertAssignable(tx, lead, userId) {
  const member = await tx.projectMember.findFirst({ where: { projectId: lead.projectId, userId } });
  const active = await tx.membership.findFirst({ where: { workspaceId: lead.workspaceId, userId, active: true } });
  if (!member || !active) throw badRequest('The assignee must be an active member of this project.');
}

/**
 * The only place a lead's assignee changes. Records history and a timeline entry, moves open
 * follow-ups to the new owner, and notifies them.
 */
export async function setAssignee(tx, lead, toUserId, { changedById = null, reason, notifyUser = true }) {
  if ((lead.assigneeId ?? null) === (toUserId ?? null)) return lead;
  const updated = await tx.lead.update({ where: { id: lead.id }, data: { assigneeId: toUserId } });
  const history = await tx.assignmentHistory.create({
    data: { leadId: lead.id, fromUserId: lead.assigneeId, toUserId, changedById, reason },
  });
  await tx.activity.create({
    data: { leadId: lead.id, actorId: changedById, type: 'ASSIGNMENT', data: { from: lead.assigneeId, to: toUserId, reason } },
  });
  await tx.followUp.updateMany({ where: { leadId: lead.id, status: 'SCHEDULED' }, data: { assigneeId: toUserId } });
  if (toUserId && notifyUser && toUserId !== changedById) {
    await notify(tx, {
      workspaceId: lead.workspaceId, userId: toUserId, category: 'ASSIGNMENT',
      title: lead.assigneeId ? 'Lead reassigned to you' : 'New lead assigned to you',
      body: `${lead.name} is now yours.`, link: `/leads/${lead.id}`, leadId: lead.id,
      dedupeKey: `assigned:${history.id}`,
    });
  }
  return updated;
}

export async function notifyUnassigned(tx, project, lead) {
  for (const userId of await managersFor(tx, project)) {
    await notify(tx, {
      workspaceId: project.workspaceId, userId, category: 'ASSIGNMENT', title: 'Lead could not be assigned',
      body: `${lead.name} (${project.name}) is in the Unassigned queue: no eligible team member.`,
      link: `/leads/${lead.id}`, leadId: lead.id, dedupeKey: `unassigned:${lead.id}:${randomUUID()}`,
    });
  }
}

/** Auto-assign one unassigned lead. Returns the chosen user id or null. */
export async function autoAssign(tx, project, lead, opts) {
  if (!project.autoAssign || project.status !== 'ACTIVE') return null;
  const userId = await pickAssignee(tx, project);
  if (userId) await setAssignee(tx, lead, userId, opts);
  return userId;
}

export function assertProjectAcceptsLeads(project) {
  if (project.status === 'ARCHIVED') throw conflict('PROJECT_ARCHIVED', 'This project is archived and cannot receive leads.');
}
