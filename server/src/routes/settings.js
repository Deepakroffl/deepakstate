import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../db.js';
import { config } from '../config.js';
import { randomToken, sha256 } from '../lib/crypto.js';
import { badRequest, notFound, parse } from '../lib/errors.js';
import { isValidZone } from '../lib/dates.js';
import { requireRole, ADMINS } from '../middleware/auth.js';
import { audit } from '../services/audit.js';
import { webhookSecret } from './inbound.js';
import { nameMap } from './leads.js';

const router = Router();
router.use(requireRole(...ADMINS));

router.patch('/workspace', async (req, res) => {
  const body = parse(z.object({
    name: z.string().trim().min(2).max(100),
    timezone: z.string().max(60).refine(isValidZone, 'Unknown timezone.'),
    reminderLeadMinutes: z.number().int().min(5).max(1440),
    escalationMinutes: z.number().int().min(5).max(10080),
    responseSlaMinutes: z.number().int().min(1).max(10080),
  }).partial().strict(), req.body);
  await prisma.workspace.update({ where: { id: req.ctx.workspaceId }, data: body });
  await audit(prisma, req.ctx.workspaceId, req.ctx.userId, 'workspace.updated', 'workspace', req.ctx.workspaceId, { fields: Object.keys(body) });
  res.json({ ok: true });
});

router.get('/audit', async (req, res) => {
  const q = parse(z.object({ page: z.coerce.number().int().min(1).default(1) }), req.query);
  const where = { workspaceId: req.ctx.workspaceId };
  const [rows, total] = await Promise.all([
    prisma.auditLog.findMany({ where, orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * 50, take: 50 }),
    prisma.auditLog.count({ where }),
  ]);
  const names = await nameMap(rows.map((r) => r.actorId));
  res.json({ total, entries: rows.map((r) => ({ ...r, actorName: names[r.actorId] ?? 'System' })) });
});

router.get('/credentials', async (req, res) => {
  const rows = await prisma.apiCredential.findMany({
    where: { workspaceId: req.ctx.workspaceId }, orderBy: { createdAt: 'desc' },
    select: { id: true, name: true, projectId: true, createdAt: true, lastUsedAt: true, revokedAt: true },
  });
  res.json({ credentials: rows, endpoint: `${config.appUrl}/api/v1/inbound/leads` });
});

router.post('/credentials', async (req, res) => {
  const body = parse(z.object({ name: z.string().trim().min(2).max(100), projectId: z.string().uuid() }), req.body);
  const project = await prisma.project.findFirst({ where: { id: body.projectId, workspaceId: req.ctx.workspaceId, status: { not: 'ARCHIVED' } } });
  if (!project) throw badRequest('Project not found.');
  const salt = randomToken(16);
  const created = await prisma.$transaction(async (tx) => {
    const c = await tx.apiCredential.create({ data: { workspaceId: req.ctx.workspaceId, name: body.name, projectId: project.id, salt, secretHash: '', createdById: req.ctx.userId } });
    await tx.apiCredential.update({ where: { id: c.id }, data: { secretHash: sha256(webhookSecret(c.id, salt)) } });
    await audit(tx, req.ctx.workspaceId, req.ctx.userId, 'credential.created', 'credential', c.id);
    return c;
  });
  res.status(201).json({ keyId: created.id, secret: webhookSecret(created.id, salt), note: 'Copy the secret now. It is not stored and will not be shown again.' });
});

router.delete('/credentials/:id', async (req, res) => {
  const r = await prisma.apiCredential.updateMany({ where: { id: req.params.id, workspaceId: req.ctx.workspaceId, revokedAt: null }, data: { revokedAt: new Date() } });
  if (!r.count) throw notFound('Credential');
  await audit(prisma, req.ctx.workspaceId, req.ctx.userId, 'credential.revoked', 'credential', req.params.id);
  res.json({ ok: true });
});

export default router;
