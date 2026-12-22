import { Router } from 'express';
import { z } from 'zod';
import { DateTime } from 'luxon';
import { prisma } from '../db.js';
import { forbidden, notFound, parse } from '../lib/errors.js';
import { followUpScope } from '../services/access.js';
import { updateFollowUp, closeFollowUp } from '../services/followups.js';
import { followUpInput, nameMap } from './leads.js';

const router = Router();

export function viewWhere(view, zone, now = new Date()) {
  const end = DateTime.fromJSDate(now, { zone }).endOf('day').toJSDate();
  const open = { status: 'SCHEDULED' };
  return {
    overdue: { ...open, dueAt: { lt: now } },
    today: { ...open, dueAt: { gte: now, lte: end } },
    upcoming: { ...open, dueAt: { gt: end } },
    visits: { ...open, type: 'SITE_VISIT' },
    completed: { status: { in: ['COMPLETED', 'CANCELLED'] } },
  }[view];
}

router.get('/', async (req, res) => {
  const q = parse(z.object({
    view: z.enum(['overdue', 'today', 'upcoming', 'visits', 'completed']).default('today'),
    assigneeId: z.string().uuid().optional(), page: z.coerce.number().int().min(1).default(1),
  }), req.query);
  const scope = await followUpScope(req.ctx);
  const mine = q.assigneeId ? { assigneeId: q.assigneeId } : {};
  const where = { AND: [scope, viewWhere(q.view, req.ctx.workspace.timezone), mine, { lead: { archivedAt: null } }] };
  const [rows, ...counts] = await Promise.all([
    prisma.followUp.findMany({
      where, include: { lead: { select: { name: true, phone: true, stage: true } } },
      orderBy: [{ dueAt: q.view === 'completed' ? 'desc' : 'asc' }, { id: 'asc' }], skip: (q.page - 1) * 50, take: 50,
    }),
    ...['overdue', 'today', 'upcoming', 'visits'].map((v) => prisma.followUp.count({ where: { AND: [scope, viewWhere(v, req.ctx.workspace.timezone), mine, { lead: { archivedAt: null } }] } })),
  ]);
  const names = await nameMap(rows.map((r) => r.assigneeId));
  res.json({
    counts: { overdue: counts[0], today: counts[1], upcoming: counts[2], visits: counts[3] },
    followUps: rows.map((r) => ({ ...r, assigneeName: names[r.assigneeId] ?? null })),
  });
});

async function owned(req) {
  const row = await prisma.followUp.findFirst({ where: { AND: [await followUpScope(req.ctx), { id: req.params.id }] } });
  if (!row) throw notFound('Follow-up');
  return row;
}

router.patch('/:id', async (req, res) => {
  const body = parse(followUpInput.partial().strict(), req.body);
  await owned(req);
  if (req.ctx.role === 'AGENT' && body.assigneeId && body.assigneeId !== req.ctx.userId) throw forbidden('Agents cannot hand tasks to others.');
  res.json(await prisma.$transaction((tx) => updateFollowUp(tx, req.params.id, req.ctx.workspace, body, req.ctx.userId)));
});

router.post('/:id/complete', async (req, res) => {
  const body = parse(z.object({ outcome: z.string().trim().min(1, 'Record what happened.').max(2000), next: followUpInput.optional() }), req.body);
  await owned(req);
  if (req.ctx.role === 'AGENT' && body.next?.assigneeId && body.next.assigneeId !== req.ctx.userId) throw forbidden('Agents can only schedule their own tasks.');
  res.json(await prisma.$transaction((tx) => closeFollowUp(tx, req.params.id, req.ctx.workspace, { status: 'COMPLETED', ...body }, req.ctx.userId)));
});

router.post('/:id/cancel', async (req, res) => {
  const body = parse(z.object({ outcome: z.string().trim().max(2000).optional() }), req.body);
  await owned(req);
  res.json(await prisma.$transaction((tx) => closeFollowUp(tx, req.params.id, req.ctx.workspace, { status: 'CANCELLED', ...body }, req.ctx.userId)));
});

export default router;
