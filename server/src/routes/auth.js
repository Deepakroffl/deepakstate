import { Router } from 'express';
import { z } from 'zod';
import { rateLimit } from 'express-rate-limit';
import { config } from '../config.js';
import { prisma } from '../db.js';
import { hashPassword, verifyPassword, randomToken, sha256 } from '../lib/crypto.js';
import { HttpError, badRequest, forbidden, parse, logError } from '../lib/errors.js';
import { sendMail, emailConfigured } from '../lib/mailer.js';
import { issueCsrf, startSession, endSession, requireAuth } from '../middleware/auth.js';
import { audit } from '../services/audit.js';
import { notify, managersFor } from '../services/notify.js';

const email = z.string().trim().toLowerCase().email().max(254);
const password = z.string().min(10, 'Use at least 10 characters.').max(200);
const name = z.string().trim().min(2).max(100);
const token = z.string().min(20).max(200);

const DUMMY_HASH = await hashPassword(randomToken());

const HOUR = 3600_000;
async function createToken(userId, purpose, ttl) {
  const value = randomToken();
  await prisma.userToken.updateMany({ where: { userId, purpose, usedAt: null }, data: { usedAt: new Date() } });
  await prisma.userToken.create({ data: { userId, purpose, tokenHash: sha256(value), expiresAt: new Date(Date.now() + ttl) } });
  return value;
}

async function consumeToken(value, purpose) {
  const row = await prisma.userToken.findUnique({ where: { tokenHash: sha256(value) } });
  if (!row || row.purpose !== purpose) throw badRequest('This link is invalid or has expired.');
  const claimed = await prisma.userToken.updateMany({ where: { id: row.id, usedAt: null, expiresAt: { gt: new Date() } }, data: { usedAt: new Date() } });
  if (!claimed.count) throw badRequest('This link is invalid or has expired.');
  return row.userId;
}

// Tokens travel in the URL fragment so they never reach server or proxy logs.
async function mailSafely(message) {
  try {
    await sendMail(message);
  } catch (e) {
    logError('auth email', e);
  }
}

const sendVerification = async (user) => mailSafely({
  to: user.email, subject: 'Verify your DeepakState email',
  text: `Hello ${user.name},\n\nVerify your email:\n${config.appUrl}/verify#token=${await createToken(user.id, 'VERIFY_EMAIL', 24 * HOUR)}\n\nThe link expires in 24 hours.`,
});

export function authRouter({ limit = 20 } = {}) {
  const router = Router();
  const limiter = rateLimit({
    windowMs: 15 * 60_000, limit, standardHeaders: 'draft-7', legacyHeaders: false,
    handler: (req, res) => res.status(429).json({ error: { code: 'RATE_LIMITED', message: 'Too many attempts. Try again in a few minutes.' } }),
  });
  const emailNote = () => (emailConfigured()
    ? 'Check your email for the next step.'
    : 'Email is not configured on this server, so nothing was delivered. The message was saved to the development outbox (run: npm run outbox).');

  router.get('/csrf', (req, res) => res.json({ token: issueCsrf(res, req.sessionRecord?.tokenHash) }));

  router.post('/signup', limiter, async (req, res) => {
    const body = parse(z.object({ name, email, password, workspaceName: z.string().trim().min(2).max(100) }), req.body);
    const passwordHash = await hashPassword(body.password);
    const existing = await prisma.user.findUnique({ where: { email: body.email } });
    if (existing) {
      // Same response as a new account, so sign-up cannot be used to discover who has one.
      await mailSafely({ to: body.email, subject: 'You already have a DeepakState account', text: `Sign in or reset your password at ${config.appUrl}/forgot` });
    } else {
      const user = await prisma.$transaction(async (tx) => {
        const u = await tx.user.create({ data: { email: body.email, name: body.name, passwordHash } });
        const workspace = await tx.workspace.create({ data: { name: body.workspaceName } });
        await tx.membership.create({ data: { workspaceId: workspace.id, userId: u.id, role: 'OWNER' } });
        await audit(tx, workspace.id, u.id, 'workspace.created', 'workspace', workspace.id);
        return u;
      });
      await sendVerification(user);
    }
    res.status(201).json({ message: emailNote() });
  });

  router.post('/verify', limiter, async (req, res) => {
    const body = parse(z.object({ token }), req.body);
    const userId = await consumeToken(body.token, 'VERIFY_EMAIL');
    await prisma.user.update({ where: { id: userId }, data: { emailVerifiedAt: new Date() } });
    res.json({ message: 'Email verified. You can sign in now.' });
  });

  router.post('/resend-verification', limiter, async (req, res) => {
    const body = parse(z.object({ email }), req.body);
    const user = await prisma.user.findUnique({ where: { email: body.email } });
    if (user && !user.emailVerifiedAt) await sendVerification(user);
    res.json({ message: emailNote() });
  });

  router.post('/login', limiter, async (req, res) => {
    const body = parse(z.object({ email, password: z.string().min(1).max(200) }), req.body);
    const user = await prisma.user.findUnique({ where: { email: body.email }, include: { memberships: { where: { active: true }, orderBy: { createdAt: 'asc' } } } });
    const ok = await verifyPassword(user?.passwordHash ?? DUMMY_HASH, body.password);
    if (!user || !ok) {
      if (user?.memberships[0]) await audit(prisma, user.memberships[0].workspaceId, user.id, 'auth.login_failed', 'user', user.id);
      throw new HttpError(401, 'BAD_CREDENTIALS', 'Email or password is incorrect.');
    }
    if (!user.emailVerifiedAt) throw new HttpError(403, 'EMAIL_UNVERIFIED', 'Verify your email before signing in.');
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
      features: { email: emailConfigured(), push: Boolean(config.vapid), vapidPublicKey: config.vapid?.publicKey ?? null },
    });
  });

  router.post('/switch-workspace', requireAuth, async (req, res) => {
    const body = parse(z.object({ workspaceId: z.string().uuid() }), req.body);
    const m = await prisma.membership.findUnique({ where: { workspaceId_userId: { workspaceId: body.workspaceId, userId: req.ctx.userId } } });
    if (!m?.active) throw forbidden();
    await startSession(req, res, req.ctx.userId, body.workspaceId);
    res.json({ ok: true });
  });

  router.post('/forgot', limiter, async (req, res) => {
    const body = parse(z.object({ email }), req.body);
    const user = await prisma.user.findUnique({ where: { email: body.email } });
    if (user) {
      await mailSafely({
        to: user.email, subject: 'Reset your DeepakState password',
        text: `Reset your password:\n${config.appUrl}/reset#token=${await createToken(user.id, 'RESET_PASSWORD', HOUR)}\n\nThe link expires in 1 hour. Ignore this if you did not ask.`,
      });
    }
    res.json({ message: emailNote() });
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
