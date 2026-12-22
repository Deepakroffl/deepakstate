import * as webpush from 'web-push';
import { config } from '../config.js';
import { prisma } from '../db.js';
import { sendMail } from '../lib/mailer.js';
import { logError } from '../lib/errors.js';

if (config.vapid) webpush.setVapidDetails(config.vapid.subject, config.vapid.publicKey, config.vapid.privateKey);

const MAX_ATTEMPTS = 5;

async function email(n, user) {
  if (n.emailStatus !== 'PENDING') return n.emailStatus;
  const res = await sendMail({ to: user.email, subject: `DeepakState: ${n.title}`, text: `${n.body}\n\n${config.appUrl}${n.link ?? ''}` });
  return res.delivered ? 'SENT' : 'NOT_CONFIGURED';
}

async function push(n) {
  if (n.pushStatus !== 'PENDING') return n.pushStatus;
  if (!config.vapid) return 'NOT_CONFIGURED';
  const subs = await prisma.pushSubscription.findMany({ where: { userId: n.userId } });
  if (!subs.length) return 'SKIPPED';
  let sent = 0;
  let lastError;
  for (const s of subs) {
    try {
      await webpush.sendNotification(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        JSON.stringify({ title: n.title, body: n.body, link: n.link }),
      );
      sent += 1;
    } catch (e) {
      if (e.statusCode === 404 || e.statusCode === 410) await prisma.pushSubscription.delete({ where: { id: s.id } });
      else lastError = e;
    }
  }
  if (!sent && lastError) throw lastError;
  return sent ? 'SENT' : 'SKIPPED';
}

/** Sends pending email/push. Rows are leased with SKIP LOCKED so parallel workers do not double-send. */
export async function deliverPending(now = new Date(), limit = 50) {
  const lease = new Date(now.getTime() + 5 * 60_000);
  const claimed = await prisma.$queryRaw`
    UPDATE "Notification" SET attempts = attempts + 1, "deliverAfter" = ${lease}::timestamp
    WHERE id IN (
      SELECT id FROM "Notification"
      WHERE ("emailStatus" = 'PENDING' OR "pushStatus" = 'PENDING') AND "deliverAfter" <= ${now}::timestamp
      ORDER BY "createdAt" LIMIT ${limit} FOR UPDATE SKIP LOCKED)
    RETURNING id`;
  for (const { id } of claimed) {
    const n = await prisma.notification.findUnique({ where: { id } });
    const member = await prisma.membership.findUnique({
      where: { workspaceId_userId: { workspaceId: n.workspaceId, userId: n.userId } }, include: { user: true },
    });
    for (const [field, send] of [['emailStatus', () => email(n, member.user)], ['pushStatus', () => push(n)]]) {
      let status;
      try {
        status = member?.active ? await send() : 'SKIPPED';
      } catch (e) {
        logError(`delivery ${field}`, e);
        status = n.attempts >= MAX_ATTEMPTS ? 'FAILED' : 'PENDING';
      }
      await prisma.notification.update({ where: { id }, data: { [field]: status } });
    }
  }
  return claimed.length;
}
