import { Router } from 'express';
import { z } from 'zod';
import { config } from '../config.js';
import { prisma } from '../db.js';
import { randomToken, sha256 } from '../lib/crypto.js';
import { badRequest, conflict, forbidden, notFound, parse, logError } from '../lib/errors.js';
import { sendMail, emailConfigured } from '../lib/mailer.js';
import { requireRole, ADMINS } from '../middleware/auth.js';
import { isAdmin, projectIdsFor } from '../services/access.js';
import { audit } from '../services/audit.js';
import { releaseLeads } from '../services/release.js';

const router = Router();
const role = z.enum(['ADMIN', 'MANAGER', 'AGENT']);

router.get('/', async (req, res) => {
  const { ctx } = req;
  const ids = await projectIdsFor(ctx);
  const members = await prisma.membership.findMany({
    where: {
      workspaceId: ctx.workspaceId,
      ...(ids ? { OR: [{ userId: ctx.userId }, { role: { in: ['OWNER', 'ADMIN'] } }] } : {}),
    },
    include: { user: true },
    orderBy: { createdAt: 'asc' },
  });
  // Managers and agents also see people who share one of their projects.
  if (ids) {
    const shared = await prisma.projectMember.findMany({ where: { projectId: { in: ids } }, select: { userId: true } });
    const known = new Set(members.map((m) => m.userId));
    members.push(...await prisma.membership.findMany({
      where: { workspaceId: ctx.workspaceId, userId: { in: shared.map((s) => s.userId).filter((id) => !known.has(id)) } },
      include: { user: true },
    }));
  }
  const invitations = isAdmin(ctx)
    ? await prisma.invitation.findMany({
      where: { workspaceId: ctx.workspaceId, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
      select: { id: true, email: true, role: true, expiresAt: true }, orderBy: { createdAt: 'desc' },
    })
    : [];
  res.json({
    members: members.map((m) => ({ userId: m.userId, name: m.user.name, email: m.user.email, role: m.role, active: m.active })),
    invitations,
  });
});

router.post('/invitations', requireRole(...ADMINS), async (req, res) => {
  const { ctx } = req;
  const body = parse(z.object({ email: z.string().trim().toLowerCase().email().max(254), role, projectIds: z.array(z.string().uuid()).max(100).default([]) }), req.body);
  if (body.role === 'ADMIN' && ctx.role !== 'OWNER') throw forbidden('Only the owner can invite admins.');
  const existing = await prisma.membership.findFirst({ where: { workspaceId: ctx.workspaceId, active: true, user: { email: body.email } } });
  if (existing) throw conflict('ALREADY_MEMBER', 'That person is already in this workspace.');
  const count = await prisma.project.count({ where: { workspaceId: ctx.workspaceId, id: { in: body.projectIds } } });
  if (count !== new Set(body.projectIds).size) throw badRequest('One of the projects was not found.');

  const token = randomToken();
  await prisma.invitation.updateMany({ where: { workspaceId: ctx.workspaceId, email: body.email, acceptedAt: null }, data: { revokedAt: new Date() } });
  const invite = await prisma.invitation.create({
    data: { workspaceId: ctx.workspaceId, email: body.email, role: body.role, projectIds: body.projectIds, tokenHash: sha256(token), invitedById: ctx.userId, expiresAt: new Date(Date.now() + 7 * 86400_000) },
  });
  await audit(prisma, ctx.workspaceId, ctx.userId, 'invitation.created', 'invitation', invite.id, { role: body.role });
  let delivered = false;
  try {
    ({ delivered } = await sendMail({
      to: body.email, subject: `Join ${ctx.workspace.name} on DeepakState`,
      text: `${ctx.user.name} invited you to ${ctx.workspace.name}.\n\nAccept:\n${config.appUrl}/invite#token=${token}\n\nThe link expires in 7 days.`,
    }));
  } catch (e) {
    logError('invite email', e);
  }
  res.status(201).json({
    id: invite.id, delivered,
    message: delivered ? 'Invitation emailed.' : emailConfigured()
      ? 'Invitation saved, but the email could not be sent. Check SMTP settings and invite again.'
      : 'Invitation created. Email is not configured, so it was NOT delivered; it is in the development outbox.',
  });
});

router.delete('/invitations/:id', requireRole(...ADMINS), async (req, res) => {
  const r = await prisma.invitation.updateMany({ where: { id: req.params.id, workspaceId: req.ctx.workspaceId, acceptedAt: null }, data: { revokedAt: new Date() } });
  if (!r.count) throw notFound('Invitation');
  await audit(prisma, req.ctx.workspaceId, req.ctx.userId, 'invitation.revoked', 'invitation', req.params.id);
  res.json({ ok: true });
});

async function target(ctx, userId) {
  const m = await prisma.membership.findUnique({ where: { workspaceId_userId: { workspaceId: ctx.workspaceId, userId } } });
  if (!m) throw notFound('Member');
  if (m.role === 'OWNER') throw forbidden('The owner cannot be changed or removed. Transfer ownership first.');
  if (m.role === 'ADMIN' && ctx.role !== 'OWNER') throw forbidden('Only the owner can change an admin.');
  return m;
}

router.patch('/:userId', requireRole(...ADMINS), async (req, res) => {
  const body = parse(z.object({ role }), req.body);
  const m = await target(req.ctx, req.params.userId);
  if (body.role === 'ADMIN' && req.ctx.role !== 'OWNER') throw forbidden('Only the owner can grant admin access.');
  await prisma.membership.update({ where: { id: m.id }, data: { role: body.role } });
  if (body.role === 'AGENT') await prisma.project.updateMany({ where: { workspaceId: req.ctx.workspaceId, managerId: m.userId }, data: { managerId: null } });
  await audit(prisma, req.ctx.workspaceId, req.ctx.userId, 'member.role_changed', 'user', m.userId, { from: m.role, to: body.role });
  res.json({ ok: true });
});

const releaseSchema = z.object({ leadAction: z.enum(['reassign', 'unassign']).optional() });

router.post('/:userId/deactivate', requireRole(...ADMINS), async (req, res) => {
  const { ctx } = req;
  const body = parse(releaseSchema, req.body);
  const m = await target(ctx, req.params.userId);
  await prisma.$transaction(async (tx) => {
    await tx.membership.update({ where: { id: m.id }, data: { active: false } });
    const projects = await tx.project.findMany({ where: { workspaceId: ctx.workspaceId }, orderBy: { id: 'asc' } });
    await releaseLeads(tx, { ctx, userId: m.userId, projects, leadAction: body.leadAction });
    await tx.projectMember.deleteMany({ where: { userId: m.userId, projectId: { in: projects.map((p) => p.id) } } });
    await tx.project.updateMany({ where: { workspaceId: ctx.workspaceId, managerId: m.userId }, data: { managerId: null } });
    await tx.session.deleteMany({ where: { userId: m.userId, workspaceId: ctx.workspaceId } });
    await audit(tx, ctx.workspaceId, ctx.userId, 'member.removed', 'user', m.userId, { leadAction: body.leadAction ?? null });
  });
  res.json({ ok: true });
});

router.post('/:userId/transfer-ownership', requireRole('OWNER'), async (req, res) => {
  const { ctx } = req;
  if (req.params.userId === ctx.userId) throw badRequest('You are already the owner.');
  const m = await prisma.membership.findUnique({ where: { workspaceId_userId: { workspaceId: ctx.workspaceId, userId: req.params.userId } } });
  if (!m?.active) throw notFound('Member');
  await prisma.$transaction(async (tx) => {
    await tx.membership.update({ where: { id: m.id }, data: { role: 'OWNER' } });
    await tx.membership.update({ where: { id: ctx.membership.id }, data: { role: 'ADMIN' } });
    await audit(tx, ctx.workspaceId, ctx.userId, 'workspace.ownership_transferred', 'user', m.userId);
  });
  res.json({ ok: true });
});

export default router;
