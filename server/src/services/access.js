import { prisma } from '../db.js';
import { notFound } from '../lib/errors.js';

export const isAdmin = (ctx) => ctx.role === 'OWNER' || ctx.role === 'ADMIN';

/** Projects a manager or agent is attached to. `null` means "all projects in the workspace". */
export async function projectIdsFor(ctx, db = prisma) {
  if (isAdmin(ctx)) return null;
  const rows = await db.project.findMany({
    where: {
      workspaceId: ctx.workspaceId,
      OR: [
        { members: { some: { userId: ctx.userId } } },
        ...(ctx.role === 'MANAGER' ? [{ managerId: ctx.userId }] : []),
      ],
    },
    select: { id: true },
  });
  return rows.map((r) => r.id);
}

// Every scope starts from workspaceId. Never query tenant data without one of these.
export async function leadScope(ctx) {
  if (isAdmin(ctx)) return { workspaceId: ctx.workspaceId };
  if (ctx.role === 'MANAGER') return { workspaceId: ctx.workspaceId, projectId: { in: await projectIdsFor(ctx) } };
  return { workspaceId: ctx.workspaceId, assigneeId: ctx.userId };
}

export async function followUpScope(ctx) {
  if (isAdmin(ctx)) return { workspaceId: ctx.workspaceId };
  if (ctx.role === 'MANAGER') return { workspaceId: ctx.workspaceId, projectId: { in: await projectIdsFor(ctx) } };
  return { workspaceId: ctx.workspaceId, assigneeId: ctx.userId, lead: { assigneeId: ctx.userId } };
}

export async function projectScope(ctx) {
  if (isAdmin(ctx)) return { workspaceId: ctx.workspaceId };
  return { workspaceId: ctx.workspaceId, id: { in: await projectIdsFor(ctx) } };
}

export async function getLead(ctx, id, db = prisma) {
  const lead = await db.lead.findFirst({ where: { AND: [await leadScope(ctx), { id }] } });
  if (!lead) throw notFound('Lead');
  return lead;
}

export async function getProject(ctx, id) {
  const project = await prisma.project.findFirst({ where: { AND: [await projectScope(ctx), { id }] } });
  if (!project) throw notFound('Project');
  return project;
}
