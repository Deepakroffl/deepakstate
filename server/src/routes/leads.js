import { Router } from 'express';
import { z } from 'zod';
import { DateTime } from 'luxon';
import { prisma } from '../db.js';
import { badRequest, forbidden, notFound, parse } from '../lib/errors.js';
import { normalizePhone } from '../lib/phone.js';
import { requireRole, ADMINS, LEADERS } from '../middleware/auth.js';
import { leadScope, getLead, getProject } from '../services/access.js';
import { intakeLead, changeStage, cancelOpenTasks, STAGES } from '../services/leads.js';
import { assertAssignable, setAssignee, lockProject, autoAssign, CLOSED_STAGES } from '../services/assignment.js';
import { scheduleFollowUp } from '../services/followups.js';
import { audit } from '../services/audit.js';

const router = Router();
const priority = z.enum(['LOW', 'MEDIUM', 'HIGH']);
const stage = z.enum(STAGES);
const opt = (max) => z.string().trim().max(max).optional();
export const followUpInput = z.object({
  type: z.enum(['CALL', 'MESSAGE', 'EMAIL', 'SITE_VISIT', 'MEETING', 'OTHER']),
  dueAt: z.coerce.date(),
  priority: priority.optional(),
  notes: z.string().trim().max(2000).optional(),
  assigneeId: z.string().uuid().optional(),
});

export const listQuery = z.object({
  q: opt(100), projectId: z.string().uuid().optional(), assigneeId: z.union([z.string().uuid(), z.literal('unassigned')]).optional(),
  stage: stage.optional(), source: opt(100), campaign: opt(300), priority: priority.optional(),
  due: z.enum(['overdue', 'today', 'upcoming', 'none']).optional(), open: z.enum(['true']).optional(),
  from: z.string().date().optional(), to: z.string().date().optional(), archived: z.enum(['true']).optional(),
  sort: z.enum(['sourceReceivedAt', 'createdAt', 'name', 'nextFollowUpAt', 'stage', 'priority']).default('createdAt'),
  order: z.enum(['asc', 'desc']).default('desc'),
  page: z.coerce.number().int().min(1).default(1), pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

export function dayRange(zone, from, to) {
  const range = {};
  if (from) range.gte = DateTime.fromISO(from, { zone }).startOf('day').toJSDate();
  if (to) range.lte = DateTime.fromISO(to, { zone }).endOf('day').toJSDate();
  return Object.keys(range).length ? range : undefined;
}

export async function leadWhere(ctx, f) {
  const zone = ctx.workspace.timezone;
  const now = new Date();
  const and = [await leadScope(ctx), { archivedAt: f.archived ? { not: null } : null }];
  if (f.q) {
    const digits = f.q.replace(/\D/g, '');
    and.push({
      OR: [
        { name: { contains: f.q, mode: 'insensitive' } }, { email: { contains: f.q, mode: 'insensitive' } },
        { location: { contains: f.q, mode: 'insensitive' } },
        ...(digits.length >= 4 ? [{ phone: { contains: normalizePhone(f.q) ?? digits } }] : []),
      ],
    });
  }
  if (f.projectId) and.push({ projectId: f.projectId });
  if (f.assigneeId) and.push({ assigneeId: f.assigneeId === 'unassigned' ? null : f.assigneeId });
  if (f.stage) and.push({ stage: f.stage });
  if (f.open) and.push({ stage: { notIn: CLOSED_STAGES } });
  if (f.source) and.push({ sourcePlatform: f.source });
  if (f.campaign) and.push({ utmCampaign: f.campaign });
  if (f.priority) and.push({ priority: f.priority });
  if (f.due === 'overdue') and.push({ nextFollowUpAt: { lt: now } });
  if (f.due === 'today') and.push({ nextFollowUpAt: { gte: now, lte: DateTime.fromJSDate(now, { zone }).endOf('day').toJSDate() } });
  if (f.due === 'upcoming') and.push({ nextFollowUpAt: { gt: DateTime.fromJSDate(now, { zone }).endOf('day').toJSDate() } });
  if (f.due === 'none') and.push({ nextFollowUpAt: null, stage: { notIn: CLOSED_STAGES } });
  const range = dayRange(zone, f.from, f.to);
  if (range) and.push({ sourceReceivedAt: range });
  return { AND: and };
}

export async function nameMap(ids) {
  const users = await prisma.user.findMany({ where: { id: { in: [...new Set(ids.filter(Boolean))] } }, select: { id: true, name: true } });
  return Object.fromEntries(users.map((u) => [u.id, u.name]));
}

router.get('/', async (req, res) => {
  const f = parse(listQuery, req.query);
  const where = await leadWhere(req.ctx, f);
  const nullable = f.sort === 'nextFollowUpAt';
  const [total, rows] = await Promise.all([
    prisma.lead.count({ where }),
    prisma.lead.findMany({
      where, include: { project: { select: { name: true } } },
      orderBy: [{ [f.sort]: nullable ? { sort: f.order, nulls: 'last' } : f.order }, { id: 'asc' }],
      skip: (f.page - 1) * f.pageSize, take: f.pageSize,
    }),
  ]);
  const names = await nameMap(rows.map((r) => r.assigneeId));
  res.json({ total, page: f.page, pageSize: f.pageSize, leads: rows.map((r) => ({ ...r, rawPayload: undefined, projectName: r.project.name, project: undefined, assigneeName: names[r.assigneeId] ?? null })) });
});

router.get('/filters', async (req, res) => {
  const where = await leadScope(req.ctx);
  const sources = await prisma.lead.findMany({ where, distinct: ['sourcePlatform'], select: { sourcePlatform: true }, take: 200 });
  const campaigns = await prisma.lead.findMany({ where, distinct: ['utmCampaign'], select: { utmCampaign: true }, take: 500 });
  res.json({ sources: sources.map((s) => s.sourcePlatform).filter(Boolean).sort(), campaigns: campaigns.map((c) => c.utmCampaign).filter(Boolean).sort() });
});

const createSchema = z.object({
  projectId: z.string().uuid(),
  name: z.string().trim().min(1).max(200),
  phone: opt(60), email: z.union([z.string().trim().email().max(254), z.literal('')]).optional(), location: opt(500),
  sourcePlatform: opt(100), utmSource: opt(300), utmMedium: opt(300), utmCampaign: opt(300), utmTerm: opt(300), utmContent: opt(300),
  landingUrl: opt(2000), priority: priority.optional(), assigneeId: z.string().uuid().optional(),
  onDuplicate: z.enum(['error', 'update', 'skip']).default('error'),
});

router.post('/', requireRole(...LEADERS), async (req, res) => {
  const { projectId, priority: p, assigneeId, onDuplicate, ...data } = parse(createSchema, req.body);
  await getProject(req.ctx, projectId);
  const result = await prisma.$transaction(async (tx) => {
    const r = await intakeLead(tx, { workspaceId: req.ctx.workspaceId, projectId, data, actorId: req.ctx.userId, via: 'manual', onDuplicate, priority: p, assigneeId });
    if (r.outcome === 'created') await audit(tx, req.ctx.workspaceId, req.ctx.userId, 'lead.created', 'lead', r.lead.id, { via: 'manual' });
    return r;
  });
  res.status(result.outcome === 'created' ? 201 : 200).json({ outcome: result.outcome, id: result.lead.id });
});

router.get('/:id', async (req, res) => {
  const lead = await getLead(req.ctx, req.params.id);
  const [project, touchpoints, activities, assignments, followUps] = await Promise.all([
    prisma.project.findUnique({ where: { id: lead.projectId } }),
    prisma.touchpoint.findMany({ where: { leadId: lead.id }, orderBy: { occurredAt: 'asc' } }),
    prisma.activity.findMany({ where: { leadId: lead.id }, orderBy: { createdAt: 'desc' }, take: 500 }),
    prisma.assignmentHistory.findMany({ where: { leadId: lead.id }, orderBy: { createdAt: 'desc' } }),
    prisma.followUp.findMany({ where: { leadId: lead.id }, orderBy: { dueAt: 'desc' } }),
  ]);
  const names = await nameMap([
    lead.assigneeId, ...activities.flatMap((a) => [a.actorId, a.data.from, a.data.to].filter((v) => /^[0-9a-f-]{36}$/.test(v ?? ''))),
    ...assignments.flatMap((a) => [a.fromUserId, a.toUserId, a.changedById]), ...followUps.map((f) => f.assigneeId),
  ]);
  const members = await prisma.projectMember.findMany({ where: { projectId: lead.projectId } });
  const active = await prisma.membership.findMany({ where: { workspaceId: req.ctx.workspaceId, active: true, userId: { in: members.map((m) => m.userId) } }, include: { user: true } });
  res.json({
    ...lead, projectName: project.name, assigneeName: names[lead.assigneeId] ?? null,
    touchpoints, names, assignments, followUps,
    activities: activities.map((a) => ({ ...a, actorName: names[a.actorId] ?? (a.actorId ? 'Former member' : 'System') })),
    assignable: active.map((m) => ({ userId: m.userId, name: m.user.name })),
  });
});

const editSchema = z.object({
  name: z.string().trim().min(1).max(200), phone: z.string().trim().max(60),
  email: z.union([z.string().trim().toLowerCase().email().max(254), z.literal('')]), location: z.string().trim().max(500),
  priority, sourcePlatform: z.string().trim().max(100), projectId: z.string().uuid(),
}).partial().strict();

router.patch('/:id', async (req, res) => {
  const body = parse(editSchema, req.body);
  const lead = await getLead(req.ctx, req.params.id);
  if (req.ctx.role === 'AGENT' && ('projectId' in body || 'sourcePlatform' in body)) throw forbidden('Agents cannot change the project or attribution.');
  const data = {};
  if (body.name !== undefined) data.name = body.name;
  if (body.email !== undefined) data.email = body.email || null;
  if (body.location !== undefined) data.location = body.location || null;
  if (body.priority !== undefined) data.priority = body.priority;
  if (body.sourcePlatform !== undefined) data.sourcePlatform = body.sourcePlatform || null;
  if (body.phone !== undefined) {
    data.phoneRaw = body.phone || null;
    data.phone = normalizePhone(body.phone);
    if (body.phone && !data.phone) throw badRequest('Enter a valid phone number (include the country code outside India).');
  }
  if (!(data.phone !== undefined ? data.phone : lead.phone) && !(data.email !== undefined ? data.email : lead.email)) throw badRequest('A lead needs a phone number or email.');
  const moving = body.projectId && body.projectId !== lead.projectId ? await getProject(req.ctx, body.projectId) : null;

  await prisma.$transaction(async (tx) => {
    const targetProject = moving?.id ?? lead.projectId;
    const project = await lockProject(tx, targetProject);
    const phone = data.phone !== undefined ? data.phone : lead.phone;
    if (phone && (moving || data.phone !== undefined)) {
      const dup = await tx.lead.findFirst({ where: { projectId: targetProject, phone, id: { not: lead.id } } });
      if (dup) throw badRequest('Another lead in that project already has this phone number.');
    }
    const changed = Object.keys(data).filter((k) => data[k] !== lead[k]);
    if (moving) data.projectId = moving.id;
    const updated = await tx.lead.update({ where: { id: lead.id }, data });
    await tx.activity.create({
      data: { leadId: lead.id, actorId: req.ctx.userId, type: 'UPDATED', data: { fields: [...changed, ...(moving ? ['project'] : [])], previous: Object.fromEntries(changed.map((k) => [k, lead[k]])) } },
    });
    if (moving) {
      await tx.followUp.updateMany({ where: { leadId: lead.id }, data: { projectId: moving.id } });
      const stays = lead.assigneeId && await tx.projectMember.findFirst({ where: { projectId: moving.id, userId: lead.assigneeId } });
      if (!stays) {
        const released = await (async () => { await setAssignee(tx, updated, null, { changedById: req.ctx.userId, reason: 'Moved to another project' }); return tx.lead.findUnique({ where: { id: lead.id } }); })();
        await autoAssign(tx, project, released, { changedById: req.ctx.userId, reason: 'Moved to another project' });
      }
    }
  });
  res.json({ ok: true });
});

router.post('/:id/notes', async (req, res) => {
  const body = parse(z.object({ text: z.string().trim().min(1).max(5000) }), req.body);
  const lead = await getLead(req.ctx, req.params.id);
  await prisma.activity.create({ data: { leadId: lead.id, actorId: req.ctx.userId, type: 'NOTE', data: { text: body.text } } });
  res.status(201).json({ ok: true });
});

router.post('/:id/contact-attempts', async (req, res) => {
  const body = parse(z.object({
    channel: z.enum(['CALL', 'WHATSAPP', 'EMAIL', 'SMS', 'IN_PERSON']),
    outcome: z.enum(['CONNECTED', 'NO_ANSWER', 'BUSY', 'WRONG_NUMBER', 'SENT']),
    note: z.string().trim().max(2000).optional(),
  }), req.body);
  const lead = await getLead(req.ctx, req.params.id);
  await prisma.$transaction(async (tx) => {
    const now = new Date();
    const connected = body.outcome === 'CONNECTED';
    const updated = await tx.lead.update({
      where: { id: lead.id },
      data: { firstResponseAt: lead.firstResponseAt ?? now, lastContactAt: now, ...(connected ? { contactedAt: lead.contactedAt ?? now } : {}) },
    });
    await tx.activity.create({ data: { leadId: lead.id, actorId: req.ctx.userId, type: 'CONTACT_ATTEMPT', data: body } });
    if (connected && ['NEW', 'ATTEMPTED'].includes(lead.stage)) await changeStage(tx, updated, 'CONTACTED', { actorId: req.ctx.userId });
    else if (!connected && lead.stage === 'NEW') await changeStage(tx, updated, 'ATTEMPTED', { actorId: req.ctx.userId });
  });
  res.status(201).json({ ok: true });
});

router.post('/:id/stage', async (req, res) => {
  const body = parse(z.object({ stage, lostReason: z.string().trim().max(500).optional() }), req.body);
  const lead = await getLead(req.ctx, req.params.id);
  await prisma.$transaction(async (tx) => {
    await changeStage(tx, lead, body.stage, { actorId: req.ctx.userId, lostReason: body.lostReason });
    await audit(tx, req.ctx.workspaceId, req.ctx.userId, 'lead.stage_changed', 'lead', lead.id, { from: lead.stage, to: body.stage });
  });
  res.json({ ok: true });
});

async function manualAssign(tx, ctx, lead, assigneeId) {
  await lockProject(tx, lead.projectId);
  if (assigneeId) await assertAssignable(tx, lead, assigneeId);
  await setAssignee(tx, lead, assigneeId, { changedById: ctx.userId, reason: 'Manual reassignment' });
  await audit(tx, ctx.workspaceId, ctx.userId, 'lead.assigned', 'lead', lead.id, { to: assigneeId });
}

router.post('/:id/assign', requireRole(...LEADERS), async (req, res) => {
  const body = parse(z.object({ assigneeId: z.string().uuid().nullable() }), req.body);
  const lead = await getLead(req.ctx, req.params.id);
  await prisma.$transaction((tx) => manualAssign(tx, req.ctx, lead, body.assigneeId));
  res.json({ ok: true });
});

router.post('/:id/follow-ups', async (req, res) => {
  const body = parse(followUpInput, req.body);
  const lead = await getLead(req.ctx, req.params.id);
  if (req.ctx.role === 'AGENT' && body.assigneeId && body.assigneeId !== req.ctx.userId) throw forbidden('Agents can only schedule their own tasks.');
  const followUp = await prisma.$transaction((tx) => scheduleFollowUp(tx, lead, req.ctx.workspace, body, req.ctx.userId));
  res.status(201).json(followUp);
});

router.post('/:id/archive', requireRole(...LEADERS), async (req, res) => {
  const body = parse(z.object({ archived: z.boolean() }), req.body);
  const lead = await getLead(req.ctx, req.params.id);
  await prisma.$transaction(async (tx) => {
    await tx.lead.update({ where: { id: lead.id }, data: { archivedAt: body.archived ? new Date() : null } });
    if (body.archived) await cancelOpenTasks(tx, lead.id, req.ctx.userId, 'Lead archived');
    await audit(tx, req.ctx.workspaceId, req.ctx.userId, body.archived ? 'lead.archived' : 'lead.restored', 'lead', lead.id);
  });
  res.json({ ok: true });
});

/** Permanent erasure for privacy requests. Removes the lead, its history and its copies in imports. */
router.delete('/:id', requireRole(...ADMINS), async (req, res) => {
  const lead = await getLead(req.ctx, req.params.id);
  if (!lead.archivedAt) throw badRequest('Archive the lead before erasing it permanently.');
  await prisma.$transaction(async (tx) => {
    await tx.importRow.updateMany({ where: { leadId: lead.id }, data: { raw: {}, message: 'Erased on request.' } });
    await tx.notification.deleteMany({ where: { leadId: lead.id } });
    await tx.inboundRequest.updateMany({ where: { leadId: lead.id }, data: { leadId: null } });
    await tx.lead.delete({ where: { id: lead.id } });
    await audit(tx, req.ctx.workspaceId, req.ctx.userId, 'lead.erased', 'lead', lead.id);
  });
  res.json({ ok: true });
});

router.post('/bulk', requireRole(...LEADERS), async (req, res) => {
  const body = parse(z.discriminatedUnion('action', [
    z.object({ action: z.literal('assign'), ids: z.array(z.string().uuid()).min(1).max(100), assigneeId: z.string().uuid().nullable() }),
    z.object({ action: z.literal('stage'), ids: z.array(z.string().uuid()).min(1).max(100), stage, lostReason: z.string().trim().max(500).optional() }),
    z.object({ action: z.literal('priority'), ids: z.array(z.string().uuid()).min(1).max(100), priority }),
  ]), req.body);
  const ids = [...new Set(body.ids)];
  const leads = await prisma.lead.findMany({ where: { AND: [await leadScope(req.ctx), { id: { in: ids } }] }, orderBy: [{ projectId: 'asc' }, { id: 'asc' }] });
  if (leads.length !== ids.length) throw notFound('One or more leads');
  await prisma.$transaction(async (tx) => {
    for (const lead of leads) {
      if (body.action === 'assign') await manualAssign(tx, req.ctx, lead, body.assigneeId);
      if (body.action === 'stage') await changeStage(tx, lead, body.stage, { actorId: req.ctx.userId, lostReason: body.lostReason });
      if (body.action === 'priority') await tx.lead.update({ where: { id: lead.id }, data: { priority: body.priority } });
    }
    await audit(tx, req.ctx.workspaceId, req.ctx.userId, `lead.bulk_${body.action}`, 'lead', null, { count: leads.length });
  });
  res.json({ updated: leads.length });
});

export default router;
