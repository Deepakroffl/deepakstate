import { rm } from 'node:fs/promises';
import pg from 'pg';
import { migrate } from '../scripts/migrate.js';

export default async function setup() {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  await client.query('DROP SCHEMA IF EXISTS public CASCADE; DROP SCHEMA IF EXISTS pgboss CASCADE; CREATE SCHEMA public;');
  await client.end();
  await rm(process.env.OUTBOX_DIR, { recursive: true, force: true });
  await migrate(process.env.DATABASE_URL, () => {});
}
