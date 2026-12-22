import { Router } from 'express';
import { z } from 'zod';
import { rateLimit } from 'express-rate-limit';
import { config } from '../config.js';
import { prisma } from '../db.js';
import { hashPassword, verifyPassword, randomToken, sha256 } from '../lib/crypto.js';
import { HttpError, badRequest, forbidden, parse } from '../lib/errors.js';
import { consumeToken } from '../lib/tokens.js';
import { issueCsrf, startSession, endSession, requireAuth } from '../middleware/auth.js';
import { audit } from '../services/audit.js';
import { notify, managersFor } from '../services/notify.js';

const email = z.string().trim().toLowerCase().email().max(254);
const password = z.string().min(10, 'Use at least 10 characters.').max(200);
const name = z.string().trim().min(2).max(100);
const token = z.string().min(20).max(200);

const DUMMY_HASH = await hashPassword(randomToken());

export function authRouter({ limit = 20 } = {}) {
  const router = Router();
  const limiter = rateLimit({
    windowMs: 15 * 60_000, limit, standardHeaders: 'draft-7', legacyHeaders: false,
    handler: (req, res) => res.status(429).json({ error: { code: 'RATE_LIMITED', message: 'Too many attempts. Try again in a few minutes.' } }),
  });
  router.get('/csrf', (req, res) => res.json({ token: issueCsrf(res, req.sessionRecord?.tokenHash) }));

  const signupOpen = async (db = prisma) => config.allowSignup || (await db.workspace.count()) === 0;

  router.get('/signup-open', async (req, res) => res.json({ open: await signupOpen() }));

  router.post('/signup', limiter, async (req, res) => {
    const body = parse(z.object({ name, email, password, workspaceName: z.string().trim().min(2).max(100) }), req.body);
    const passwordHash = await hashPassword(body.password);
    const { user, workspace } = await prisma.$transaction(async (tx) => {
      // Serialises sign-ups, so two people cannot both claim a fresh installation.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(81642)`;
      if (!(await signupOpen(tx))) throw new HttpError(403, 'SIGNUP_CLOSED', 'Sign-up is closed. Ask your workspace owner for an invitation.');
      if (await tx.user.findUnique({ where: { email: body.email } })) throw new HttpError(409, 'ACCOUNT_EXISTS', 'An account with this email already exists. Sign in instead.');
      const u = await tx.user.create({ data: { email: body.email, name: body.name, passwordHash, emailVerifiedAt: new Date() } });
      const w = await tx.workspace.create({ data: { name: body.workspaceName } });
      await tx.membership.create({ data: { workspaceId: w.id, userId: u.id, role: 'OWNER' } });
      await audit(tx, w.id, u.id, 'workspace.created', 'workspace', w.id);
      return { user: u, workspace: w };
    });
    await startSession(req, res, user.id, workspace.id);
    res.status(201).json({ ok: true });
  });

  router.post('/login', limiter, async (req, res) => {
    const body = parse(z.object({ email, password: z.string().min(1).max(200) }), req.body);
    const user = await prisma.user.findUnique({ where: { email: body.email }, include: { memberships: { where: { active: true }, orderBy: { createdAt: 'asc' } } } });
    const ok = await verifyPassword(user?.passwordHash ?? DUMMY_HASH, body.password);
    if (!user || !ok) {
      if (user?.memberships[0]) await audit(prisma, user.memberships[0].workspaceId, user.id, 'auth.login_failed', 'user', user.id);
      throw new HttpError(401, 'BAD_CREDENTIALS', 'Email or password is incorrect.');
    }
    if (!user.memberships.length) throw forbidden('Your access has been removed. Ask a workspace admin for a new invitation.');
    await startSession(req, res, user.id, user.memberships[0].workspaceId);
    await audit(prisma, user.memberships[0].workspaceId, user.id, 'auth.login', 'user', user.id);
    res.json({ ok: true });
  });

  router.post('/logout', async (req, res) => {
    await endSession(req, res);
    res.json({ ok: true });
  });

  router.get('/me', requireAuth, async (req, res) => {
    const { user, workspace, role } = req.ctx;
    const memberships = await prisma.membership.findMany({ where: { userId: user.id, active: true }, include: { workspace: true } });
    res.json({
      user: { id: user.id, name: user.name, email: user.email },
      role,
      workspace: {
        id: workspace.id, name: workspace.name, timezone: workspace.timezone, reminderLeadMinutes: workspace.reminderLeadMinutes,
        escalationMinutes: workspace.escalationMinutes, responseSlaMinutes: workspace.responseSlaMinutes,
      },
      workspaces: memberships.map((m) => ({ id: m.workspaceId, name: m.workspace.name, role: m.role })),
      features: { push: Boolean(config.vapid), vapidPublicKey: config.vapid?.publicKey ?? null },
    });
  });

  router.post('/switch-workspace', requireAuth, async (req, res) => {
    const body = parse(z.object({ workspaceId: z.string().uuid() }), req.body);
    const m = await prisma.membership.findUnique({ where: { workspaceId_userId: { workspaceId: body.workspaceId, userId: req.ctx.userId } } });
    if (!m?.active) throw forbidden();
    await startSession(req, res, req.ctx.userId, body.workspaceId);
    res.json({ ok: true });
  });

  router.post('/reset', limiter, async (req, res) => {
    const body = parse(z.object({ token, password }), req.body);
    const userId = await consumeToken(body.token, 'RESET_PASSWORD');
    await prisma.$transaction([
      prisma.user.update({ where: { id: userId }, data: { passwordHash: await hashPassword(body.password), emailVerifiedAt: new Date() } }),
      prisma.session.deleteMany({ where: { userId } }),
    ]);
    res.json({ message: 'Password changed. Sign in with your new password.' });
  });

  router.post('/change-password', limiter, requireAuth, async (req, res) => {
    const body = parse(z.object({ currentPassword: z.string().max(200), password }), req.body);
    if (!(await verifyPassword(req.ctx.user.passwordHash, body.currentPassword))) throw badRequest('Current password is incorrect.');
    await prisma.user.update({ where: { id: req.ctx.userId }, data: { passwordHash: await hashPassword(body.password) } });
    await prisma.session.deleteMany({ where: { userId: req.ctx.userId } });
    req.sessionRecord = null;
    await startSession(req, res, req.ctx.userId, req.ctx.workspaceId);
    res.json({ ok: true });
  });

  const findInvite = async (value) => {
    const invite = await prisma.invitation.findUnique({ where: { tokenHash: sha256(value) }, include: { workspace: true } });
    if (!invite || invite.acceptedAt || invite.revokedAt || invite.expiresAt < new Date()) throw badRequest('This invitation is invalid or has expired.');
    return invite;
  };

  router.post('/invite-info', limiter, async (req, res) => {
    const invite = await findInvite(parse(z.object({ token }), req.body).token);
    const existing = await prisma.user.findUnique({ where: { email: invite.email } });
    res.json({ email: invite.email, workspaceName: invite.workspace.name, role: invite.role, hasAccount: Boolean(existing) });
  });

  router.post('/accept-invite', limiter, async (req, res) => {
    const body = parse(z.object({ token, name: name.optional(), password: z.string().min(1).max(200) }), req.body);
    const invite = await findInvite(body.token);
    let user = await prisma.user.findUnique({ where: { email: invite.email } });
    let passwordHash;
    if (user) {
      if (!(await verifyPassword(user.passwordHash, body.password))) throw badRequest('Enter the password of your existing account.');
    } else {
      parse(z.object({ name, password }), body);
      passwordHash = await hashPassword(body.password);
    }
    user = await prisma.$transaction(async (tx) => {
      const claimed = await tx.invitation.updateMany({ where: { id: invite.id, acceptedAt: null, revokedAt: null }, data: { acceptedAt: new Date() } });
      if (!claimed.count) throw badRequest('This invitation was already used.');
      const u = user
        ? await tx.user.update({ where: { id: user.id }, data: { emailVerifiedAt: user.emailVerifiedAt ?? new Date() } })
        : await tx.user.create({ data: { email: invite.email, name: body.name, passwordHash, emailVerifiedAt: new Date() } });
      await tx.membership.upsert({
        where: { workspaceId_userId: { workspaceId: invite.workspaceId, userId: u.id } },
        create: { workspaceId: invite.workspaceId, userId: u.id, role: invite.role },
        update: { role: invite.role, active: true },
      });
      const projects = await tx.project.findMany({ where: { workspaceId: invite.workspaceId, id: { in: invite.projectIds } } });
      for (const p of projects) {
        await tx.projectMember.upsert({
          where: { projectId_userId: { projectId: p.id, userId: u.id } },
          create: { projectId: p.id, userId: u.id, receivesLeads: invite.role === 'AGENT' },
          update: {},
        });
      }
      await audit(tx, invite.workspaceId, u.id, 'invitation.accepted', 'invitation', invite.id, { role: invite.role });
      for (const userId of await managersFor(tx, { workspaceId: invite.workspaceId, managerId: invite.invitedById })) {
        await notify(tx, {
          workspaceId: invite.workspaceId, userId, category: 'TEAM', title: 'Invitation accepted',
          body: `${u.name} joined your workspace.`, link: '/team', dedupeKey: `invite:${invite.id}`,
        });
      }
      return u;
    });
    await startSession(req, res, user.id, invite.workspaceId);
    res.json({ ok: true });
  });

  return router;
}
