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

export const config = {
  isProd,
  isTest: env.NODE_ENV === 'test',
  port: Number(env.PORT || 4000),
  databaseUrl: required('DATABASE_URL'),
  appSecret,
  // Off: sign-up works only until the first workspace exists. Invitations still work.
  allowSignup: env.ALLOW_SIGNUP === 'true',
  // Hosted free databases allow few connections; lower DB_POOL_MAX there.
  dbPoolMax: Number(env.DB_POOL_MAX || 15),
  // Run background jobs inside the web process, for hosts without a separate worker.
  runWorkerInApi: env.RUN_WORKER_IN_API === 'true',
  appUrl: new URL(env.APP_URL || 'http://localhost:5173').origin,
  trustProxy: Number(env.TRUST_PROXY || 0),
  vapid: env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY
    ? { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY, subject: env.VAPID_SUBJECT || 'mailto:admin@localhost' }
    : null,
};
