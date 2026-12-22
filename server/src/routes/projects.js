import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../db.js';
import { badRequest, conflict, forbidden, parse } from '../lib/errors.js';
import { requireRole, ADMINS, LEADERS } from '../middleware/auth.js';
import { getProject, projectScope, isAdmin } from '../services/access.js';
import { lockProject, autoAssign, CLOSED_STAGES } from '../services/assignment.js';
import { releaseLeads } from '../services/release.js';
import { audit } from '../services/audit.js';
import { notify } from '../services/notify.js';

const router = Router();
const fields = {
  name: z.string().trim().min(2).max(100),
  description: z.string().trim().max(2000).nullish(),
  location: z.string().trim().max(300).nullish(),
  status: z.enum(['ACTIVE', 'ON_HOLD', 'COMPLETED', 'ARCHIVED']),
  metadata: z.record(z.string().max(60), z.string().max(500)),
  managerId: z.string().uuid().nullable(),
  autoAssign: z.boolean(),
  capacity: z.number().int().min(1).max(10000).nullable(),
};
const createSchema = z.object(fields).partial().required({ name: true });
const updateSchema = z.object(fields).partial().strict();

async function assertManager(ctx, userId) {
  if (!userId) return;
  const m = await prisma.membership.findFirst({ where: { workspaceId: ctx.workspaceId, userId, active: true, role: { in: LEADERS } } });
  if (!m) throw badRequest('The project manager must be an active manager, admin or owner.');
}

async function assertUniqueName(ctx, name, exceptId) {
  const other = await prisma.project.findFirst({ where: { workspaceId: ctx.workspaceId, name: { equals: name, mode: 'insensitive' }, NOT: { id: exceptId ?? '' } } });
  if (other) throw conflict('NAME_TAKEN', 'A project with this name already exists.');
}

router.get('/', async (req, res) => {
  const projects = await prisma.project.findMany({ where: await projectScope(req.ctx), include: { _count: { select: { members: true, leads: true } } }, orderBy: { createdAt: 'asc' } });
  const ids = projects.map((p) => p.id);
  const open = await prisma.lead.groupBy({
    by: ['projectId'], _count: true,
    where: { projectId: { in: ids }, stage: { notIn: CLOSED_STAGES }, archivedAt: null, ...(req.ctx.role === 'AGENT' ? { assigneeId: req.ctx.userId } : {}) },
  });
  const openBy = Object.fromEntries(open.map((o) => [o.projectId, o._count]));
  res.json({
    projects: projects.map(({ _count, ...p }) => ({ ...p, assignCounter: undefined, members: _count.members, leads: req.ctx.role === 'AGENT' ? undefined : _count.leads, openLeads: openBy[p.id] ?? 0 })),
  });
});

router.post('/', requireRole(...ADMINS), async (req, res) => {
  const body = parse(createSchema, req.body);
  await assertUniqueName(req.ctx, body.name);
  await assertManager(req.ctx, body.managerId);
  const project = await prisma.project.create({ data: { ...body, workspaceId: req.ctx.workspaceId } });
  if (body.managerId) await prisma.projectMember.create({ data: { projectId: project.id, userId: body.managerId, receivesLeads: false } });
  await audit(prisma, req.ctx.workspaceId, req.ctx.userId, 'project.created', 'project', project.id);
  res.status(201).json(project);
});

router.get('/:id', async (req, res) => {
  const project = await getProject(req.ctx, req.params.id);
  const members = await prisma.projectMember.findMany({ where: { projectId: project.id }, orderBy: { createdAt: 'asc' } });
  const people = await prisma.membership.findMany({ where: { workspaceId: req.ctx.workspaceId, userId: { in: members.map((m) => m.userId) } }, include: { user: true } });
  const by = Object.fromEntries(people.map((p) => [p.userId, p]));
  const base = { projectId: project.id, archivedAt: null, stage: { notIn: CLOSED_STAGES } };
  const open = await prisma.lead.groupBy({ by: ['assigneeId'], _count: true, where: base });
  const overdue = await prisma.lead.groupBy({ by: ['assigneeId'], _count: true, where: { ...base, nextFollowUpAt: { lt: new Date() } } });
  const count = (list, id) => list.find((x) => x.assigneeId === id)?._count ?? 0;
  const agent = req.ctx.role === 'AGENT';
  res.json({
    ...project,
    unassigned: agent ? undefined : count(open, null),
    team: members.filter((m) => by[m.userId]).map((m) => ({
      userId: m.userId, name: by[m.userId].user.name, role: by[m.userId].role, receivesLeads: m.receivesLeads,
      openLeads: !agent || m.userId === req.ctx.userId ? count(open, m.userId) : undefined,
      overdue: !agent || m.userId === req.ctx.userId ? count(overdue, m.userId) : undefined,
    })),
  });
});

router.patch('/:id', requireRole(...LEADERS), async (req, res) => {
  const body = parse(updateSchema, req.body);
  const project = await getProject(req.ctx, req.params.id);
  if (!isAdmin(req.ctx) && ['status', 'managerId', 'name'].some((k) => k in body)) throw forbidden('Only an admin can rename, archive or change the manager of a project.');
  if (body.name) await assertUniqueName(req.ctx, body.name, project.id);
  await assertManager(req.ctx, body.managerId);
  const updated = await prisma.project.update({ where: { id: project.id }, data: body });
  if (body.managerId) {
    await prisma.projectMember.upsert({
      where: { projectId_userId: { projectId: project.id, userId: body.managerId } },
      create: { projectId: project.id, userId: body.managerId, receivesLeads: false }, update: {},
    });
  }
  const action = body.status === 'ARCHIVED' ? 'project.archived' : 'project.updated';
  await audit(prisma, req.ctx.workspaceId, req.ctx.userId, action, 'project', project.id, { fields: Object.keys(body) });
  res.json(updated);
});

router.delete('/:id', requireRole(...ADMINS), async (req, res) => {
  const project = await getProject(req.ctx, req.params.id);
  if (await prisma.lead.count({ where: { projectId: project.id } })) throw conflict('HAS_HISTORY', 'This project has leads and history. Archive it instead.');
  await prisma.project.delete({ where: { id: project.id } });
  await audit(prisma, req.ctx.workspaceId, req.ctx.userId, 'project.deleted', 'project', project.id);
  res.json({ ok: true });
});

router.put('/:id/members/:userId', requireRole(...LEADERS), async (req, res) => {
  const body = parse(z.object({ receivesLeads: z.boolean().optional() }), req.body);
  const project = await getProject(req.ctx, req.params.id);
  const member = await prisma.membership.findFirst({ where: { workspaceId: req.ctx.workspaceId, userId: req.params.userId, active: true } });
  if (!member) throw badRequest('That person is not an active workspace member.');
  const where = { projectId_userId: { projectId: project.id, userId: member.userId } };
  const existing = await prisma.projectMember.findUnique({ where });
  await prisma.projectMember.upsert({
    where,
    create: { projectId: project.id, userId: member.userId, receivesLeads: body.receivesLeads ?? member.role === 'AGENT' },
    update: body,
  });
  if (!existing) {
    await notify(prisma, {
      workspaceId: req.ctx.workspaceId, userId: member.userId, category: 'TEAM', title: 'Added to a project',
      body: `You are now on ${project.name}.`, link: `/projects/${project.id}`, dedupeKey: `project-add:${project.id}:${Date.now()}`,
    });
  }
  await audit(prisma, req.ctx.workspaceId, req.ctx.userId, existing ? 'project.member_updated' : 'project.member_added', 'project', project.id, { userId: member.userId });
  res.json({ ok: true });
});

router.post('/:id/members/:userId/remove', requireRole(...LEADERS), async (req, res) => {
  const body = parse(z.object({ leadAction: z.enum(['reassign', 'unassign']).optional() }), req.body);
  const project = await getProject(req.ctx, req.params.id);
  await prisma.$transaction(async (tx) => {
    await lockProject(tx, project.id);
    const removed = await tx.projectMember.deleteMany({ where: { projectId: project.id, userId: req.params.userId } });
    if (!removed.count) throw badRequest('That person is not on this project.');
    await releaseLeads(tx, { ctx: req.ctx, userId: req.params.userId, projects: [project], leadAction: body.leadAction });
    if (project.managerId === req.params.userId) await tx.project.update({ where: { id: project.id }, data: { managerId: null } });
    await audit(tx, req.ctx.workspaceId, req.ctx.userId, 'project.member_removed', 'project', project.id, { userId: req.params.userId, leadAction: body.leadAction ?? null });
  });
  res.json({ ok: true });
});

router.post('/:id/assign-unassigned', requireRole(...LEADERS), async (req, res) => {
  const project = await getProject(req.ctx, req.params.id);
  if (!project.autoAssign) throw badRequest('Turn on automatic assignment for this project first.');
  let assigned = 0;
  const waiting = await prisma.lead.findMany({ where: { projectId: project.id, assigneeId: null, archivedAt: null, stage: { notIn: CLOSED_STAGES } }, orderBy: { createdAt: 'asc' }, take: 500 });
  for (const { id } of waiting) {
    const chosen = await prisma.$transaction(async (tx) => {
      const locked = await lockProject(tx, project.id);
      const lead = await tx.lead.findUnique({ where: { id } });
      if (lead.assigneeId) return null;
      return autoAssign(tx, locked, lead, { changedById: req.ctx.userId, reason: 'Assigned from the Unassigned queue' });
    });
    if (chosen) assigned += 1;
  }
  res.json({ assigned, remaining: waiting.length - assigned });
});

export default router;
