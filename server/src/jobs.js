import PgBoss from 'pg-boss';
import pg from 'pg';
import { config } from './config.js';
import { prisma } from './db.js';
import { logError } from './lib/errors.js';
import { dueReminderIds, fireReminder } from './services/reminders.js';
import { deliverPending } from './services/delivery.js';
import { processImport } from './services/imports.js';

const RETRY = { retryLimit: 5, retryDelay: 30, retryBackoff: true };

/**
 * Durable background processing. What needs doing lives in PostgreSQL (Reminder, Notification and
 * ImportJob rows), so nothing is lost if this process stops. pg-boss runs a sweep every minute and
 * executes the jobs with retries; LISTEN only reduces latency.
 */
export async function startWorker() {
  const boss = new PgBoss({ connectionString: config.databaseUrl, max: Math.min(config.dbPoolMax, 10) });
  boss.on('error', (e) => logError('pg-boss', e));
  await boss.start();
  for (const queue of ['sweep', 'reminder', 'import', 'deliver']) await boss.createQueue(queue);

  await boss.work('sweep', async () => {
    for (const id of await dueReminderIds()) await boss.send('reminder', { id }, { ...RETRY, singletonKey: id });
    const imports = await prisma.importJob.findMany({
      where: { status: { in: ['QUEUED', 'PROCESSING'] } }, select: { id: true },
    });
    for (const { id } of imports) await boss.send('import', { id }, { ...RETRY, singletonKey: id, expireInMinutes: 30 });
    await boss.send('deliver', {}, RETRY);
    await prisma.session.deleteMany({ where: { expiresAt: { lt: new Date() } } });
  });
  await boss.work('reminder', { batchSize: 1, pollingIntervalSeconds: 1 }, async ([job]) => {
    await fireReminder(job.data.id);
  });
  await boss.work('import', { pollingIntervalSeconds: 1 }, async ([job]) => {
    await processImport(job.data.id);
    await boss.send('deliver', {});
  });
  await boss.work('deliver', { pollingIntervalSeconds: 2 }, async () => {
    await deliverPending();
  });

  await boss.schedule('sweep', '* * * * *');
  await boss.send('sweep', {});

  const listener = new pg.Client({ connectionString: config.databaseUrl });
  listener.on('error', (e) => logError('worker listener', e));
  await listener.connect();
  listener.on('notification', ({ channel, payload }) => {
    const send = channel === 'ds_import' ? boss.send('import', { id: payload }, { ...RETRY, singletonKey: payload, expireInMinutes: 30 }) : boss.send('deliver', {}, { singletonKey: 'now' });
    send.catch((e) => logError('enqueue', e));
  });
  await listener.query('LISTEN ds_import');
  await listener.query('LISTEN ds_notification');

  return {
    boss,
    stop: async () => {
      await listener.end();
      await boss.stop({ graceful: true, wait: true, timeout: 10000 });
    },
  };
}
