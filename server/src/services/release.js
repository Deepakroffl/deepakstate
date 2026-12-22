import { conflict } from '../lib/errors.js';
import { lockProject, pickAssignee, setAssignee, notifyUnassigned, CLOSED_STAGES } from './assignment.js';

/**
 * Before a person leaves a project or workspace their open leads must be handled explicitly:
 * redistributed to eligible teammates, or left in the Unassigned queue. Run after they have
 * been made ineligible, inside the same transaction.
 */
export async function releaseLeads(tx, { ctx, userId, projects, leadAction }) {
  const open = await tx.lead.findMany({
    where: { workspaceId: ctx.workspaceId, assigneeId: userId, projectId: { in: projects.map((p) => p.id) }, stage: { notIn: CLOSED_STAGES }, archivedAt: null },
    orderBy: [{ projectId: 'asc' }, { createdAt: 'asc' }],
  });
  if (open.length && !leadAction) {
    throw conflict('HAS_OPEN_LEADS', `This person has ${open.length} open lead(s). Choose to reassign them or leave them unassigned.`, { openLeads: open.length });
  }
  for (const lead of open) {
    const project = await lockProject(tx, lead.projectId);
    await tx.projectMember.updateMany({ where: { projectId: lead.projectId, userId }, data: { receivesLeads: false } });
    const next = leadAction === 'reassign' ? await pickAssignee(tx, project) : null;
    await setAssignee(tx, lead, next, { changedById: ctx.userId, reason: 'Previous owner removed from the team' });
    if (!next && leadAction === 'reassign') await notifyUnassigned(tx, project, lead);
  }
  return open.length;
}
