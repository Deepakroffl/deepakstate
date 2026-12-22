import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../db.js';
import { badRequest, parse } from '../lib/errors.js';
import { mergePrefs, CATEGORIES } from '../services/notify.js';
import { config } from '../config.js';
import { emailConfigured } from '../lib/mailer.js';

const router = Router();
const mine = (req) => ({ userId: req.ctx.userId, workspaceId: req.ctx.workspaceId });

router.get('/', async (req, res) => {
  const q = parse(z.object({ page: z.coerce.number().int().min(1).default(1) }), req.query);
  const [items, unread, total] = await Promise.all([
    prisma.notification.findMany({
      where: mine(req), orderBy: { createdAt: 'desc' }, skip: (q.page - 1) * 30, take: 30,
      select: { id: true, category: true, title: true, body: true, link: true, readAt: true, createdAt: true, emailStatus: true, pushStatus: true },
    }),
    prisma.notification.count({ where: { ...mine(req), readAt: null } }),
    prisma.notification.count({ where: mine(req) }),
  ]);
  res.json({ items, unread, total });
});

router.post('/read-all', async (req, res) => {
  await prisma.notification.updateMany({ where: { ...mine(req), readAt: null }, data: { readAt: new Date() } });
  res.json({ ok: true });
});

router.post('/:id/read', async (req, res) => {
  await prisma.notification.updateMany({ where: { ...mine(req), id: req.params.id, readAt: null }, data: { readAt: new Date() } });
  res.json({ ok: true });
});

const time = z.union([z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/), z.literal('')]);

router.get('/preferences', (req, res) => {
  res.json({ ...mergePrefs(req.ctx.membership.preferences), configured: { email: emailConfigured(), push: Boolean(config.vapid) } });
});

router.put('/preferences', async (req, res) => {
  const body = parse(z.object({ email: z.partialRecord(z.enum(CATEGORIES), z.boolean()), push: z.partialRecord(z.enum(CATEGORIES), z.boolean()), quietStart: time, quietEnd: time }).partial(), req.body);
  await prisma.membership.update({ where: { id: req.ctx.membership.id }, data: { preferences: mergePrefs({ ...req.ctx.membership.preferences, ...body }) } });
  res.json({ ok: true });
});

// Only real browser push services, so this endpoint cannot be used to reach arbitrary hosts.
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/, /^web\.push\.apple\.com$/];

router.post('/push-subscriptions', async (req, res) => {
  if (!config.vapid) throw badRequest('Browser push is not configured on this server.');
  const body = parse(z.object({ endpoint: z.string().url().max(1000), keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }) }), req.body);
  const url = new URL(body.endpoint);
  if (url.protocol !== 'https:' || !PUSH_HOSTS.some((h) => h.test(url.hostname))) throw badRequest('Unsupported push service.');
  const data = { userId: req.ctx.userId, p256dh: body.keys.p256dh, auth: body.keys.auth };
  await prisma.pushSubscription.upsert({ where: { endpoint: body.endpoint }, create: { endpoint: body.endpoint, ...data }, update: data });
  res.status(201).json({ ok: true });
});

router.delete('/push-subscriptions', async (req, res) => {
  const body = parse(z.object({ endpoint: z.string().max(1000) }), req.body);
  await prisma.pushSubscription.deleteMany({ where: { endpoint: body.endpoint, userId: req.ctx.userId } });
  res.json({ ok: true });
});

export default router;
