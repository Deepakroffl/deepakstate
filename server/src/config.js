const env = process.env;
const isProd = env.NODE_ENV === 'production';

function required(name) {
  const v = env[name];
  if (!v) throw new Error(`Missing required environment variable ${name} (see .env.example)`);
  return v;
}

const appSecret = required('APP_SECRET');
if (appSecret.length < 32 || (isProd && appSecret.startsWith('change-me'))) {
  throw new Error('APP_SECRET must be a random string of at least 32 characters');
}
if (isProd && !env.SMTP_HOST) {
  throw new Error('SMTP_HOST is required in production: sign-up verification and password reset depend on email');
}

export const config = {
  isProd,
  isTest: env.NODE_ENV === 'test',
  port: Number(env.PORT || 4000),
  databaseUrl: required('DATABASE_URL'),
  appSecret,
  appUrl: new URL(env.APP_URL || 'http://localhost:5173').origin,
  trustProxy: Number(env.TRUST_PROXY || 0),
  smtp: env.SMTP_HOST
    ? { host: env.SMTP_HOST, port: Number(env.SMTP_PORT || 587), user: env.SMTP_USER, pass: env.SMTP_PASS, secure: env.SMTP_SECURE === 'true' }
    : null,
  mailFrom: env.MAIL_FROM || 'DeepakState <no-reply@localhost>',
  outboxDir: env.OUTBOX_DIR || new URL('../var/outbox/', import.meta.url).pathname,
  vapid: env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY
    ? { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY, subject: env.VAPID_SUBJECT || 'mailto:admin@localhost' }
    : null,
};
