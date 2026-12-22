// Development only: show the latest emails that were written instead of sent.
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

const dir = process.env.OUTBOX_DIR || new URL('../var/outbox/', import.meta.url).pathname;
const files = (await readdir(dir).catch(() => [])).sort().slice(-Number(process.argv[2] || 3));
if (!files.length) console.log('Outbox is empty.');
for (const f of files) {
  const m = JSON.parse(await readFile(path.join(dir, f), 'utf8'));
  console.log(`\n--- ${m.createdAt}\nTo: ${m.to}\nSubject: ${m.subject}\n\n${m.text}`);
}
