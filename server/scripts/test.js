// Runs the API tests against a dedicated database that is wiped on every run.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import path from 'node:path';

const envFile = fileURLToPath(new URL('../../.env', import.meta.url));
if (existsSync(envFile)) process.loadEnvFile(envFile);
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error('Set TEST_DATABASE_URL to an empty database used only for tests.');
if (!new URL(url).pathname.endsWith('_test')) throw new Error('For safety, the test database name must end in _test.');

const env = {
  ...process.env, NODE_ENV: 'test', DATABASE_URL: url, APP_SECRET: 'test-secret-test-secret-test-secret-1234',
  APP_URL: 'http://localhost:5173', SMTP_HOST: '', VAPID_PUBLIC_KEY: '', VAPID_PRIVATE_KEY: '', OUTBOX_DIR: fileURLToPath(new URL('../var/test-outbox/', import.meta.url)),
};
const vitest = path.join(path.dirname(createRequire(import.meta.url).resolve('vitest/package.json')), 'vitest.mjs');
const r = spawnSync(process.execPath, [vitest, 'run', ...process.argv.slice(2)], { env, stdio: 'inherit', cwd: fileURLToPath(new URL('..', import.meta.url)) });
process.exit(r.status ?? 1);
