import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import nodemailer from 'nodemailer';
import { config } from '../config.js';
import { randomToken } from './crypto.js';

export const emailConfigured = () => Boolean(config.smtp);

let transport;
/**
 * Sends through SMTP when configured. Without SMTP (development only) the message is written
 * to a local outbox folder and reported as NOT delivered.
 */
export async function sendMail({ to, subject, text }) {
  if (config.smtp) {
    transport ??= nodemailer.createTransport({
      host: config.smtp.host, port: config.smtp.port, secure: config.smtp.secure,
      auth: config.smtp.user ? { user: config.smtp.user, pass: config.smtp.pass } : undefined,
    });
    await transport.sendMail({ from: config.mailFrom, to, subject, text });
    return { delivered: true };
  }
  if (config.isProd) return { delivered: false };
  await mkdir(config.outboxDir, { recursive: true });
  const file = path.join(config.outboxDir, `${Date.now()}-${randomToken(4)}.json`);
  await writeFile(file, JSON.stringify({ to, subject, text, createdAt: new Date().toISOString() }, null, 2), { mode: 0o600 });
  if (!config.isTest) console.log(`[mail] SMTP not configured: message NOT delivered, saved to ${file}`);
  return { delivered: false };
}
