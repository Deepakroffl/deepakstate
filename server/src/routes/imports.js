import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { prisma } from '../db.js';
import { badRequest, conflict, notFound, parse } from '../lib/errors.js';
import { isValidZone } from '../lib/dates.js';
import { toCsv } from '../lib/csv.js';
import { requireRole, ADMINS } from '../middleware/auth.js';
import { parseUpload, suggestMapping, previewImport, mappingContext, FIELDS, MAX_BYTES, MAX_ROWS } from '../services/imports.js';
import { audit } from '../services/audit.js';

const router = Router();
router.use(requireRole(...ADMINS));
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_BYTES, files: 1, fields: 0 } }).single('file');

const options = z.object({
  mapping: z.partialRecord(z.enum(FIELDS), z.string().max(200)),
  timezone: z.string().max(60).refine(isValidZone, 'Unknown timezone.').default('Asia/Kolkata'),
  defaultProjectId: z.string().uuid().nullish(),
});

async function job(req) {
  const row = await prisma.importJob.findFirst({ where: { id: req.params.id, workspaceId: req.ctx.workspaceId } });
  if (!row) throw notFound('Import');
  return row;
}

router.get('/template.csv', (req, res) => {
  res.type('text/csv').attachment('deepakstate-import-template.csv').send(toCsv(
    ['Name', 'Phone', 'Email', 'Location', 'Project', 'Source', 'Lead Date', 'Lead ID', 'Landing Page URL', 'UTM Source', 'UTM Medium', 'UTM Campaign'],
    [['Sample Person', '98765 43210', 'sample@example.com', 'Adyar, Chennai', '', 'Facebook', '21/12/2026 14:30', 'L-1001', 'https://example.com/?utm_source=facebook&utm_campaign=launch', '', '', '']],
  ));
});

router.post('/', (req, res, next) => upload(req, res, (err) => {
  if (!err) return next();
  return next(badRequest(err.code === 'LIMIT_FILE_SIZE' ? 'The file is larger than 5 MB.' : 'Upload a single CSV or XLSX file.'));
}), async (req, res) => {
  if (!req.file) throw badRequest('Choose a file to upload.');
  const { headers, rows } = await parseUpload(req.file);
  const fileName = Buffer.from(req.file.originalname, 'latin1').toString('utf8').replace(/[^\p{L}\p{N} ._()-]/gu, '_').slice(0, 150);
  const created = await prisma.$transaction(async (tx) => {
    const j = await tx.importJob.create({ data: { workspaceId: req.ctx.workspaceId, createdById: req.ctx.userId, fileName, headers, totalRows: rows.length } });
    await tx.importRow.createMany({ data: rows.map((r) => ({ jobId: j.id, rowNumber: r.rowNumber, raw: r.raw })) });
    await audit(tx, req.ctx.workspaceId, req.ctx.userId, 'import.uploaded', 'import', j.id, { rows: rows.length });
    return j;
  });
  res.status(201).json({ id: created.id, fileName, headers, totalRows: rows.length, sample: rows.slice(0, 5).map((r) => r.raw), suggestedMapping: suggestMapping(headers), maxRows: MAX_ROWS });
});

router.post('/:id/preview', async (req, res) => {
  const body = parse(options, req.body);
  const j = await job(req);
  if (j.status !== 'UPLOADED') throw conflict('ALREADY_STARTED', 'This import has already been started.');
  res.json(await previewImport(j, body));
});

router.post('/:id/commit', async (req, res) => {
  const body = parse(options.extend({ duplicateAction: z.enum(['skip', 'update'], { message: 'Choose what to do with duplicates.' }) }), req.body);
  const j = await job(req);
  await mappingContext(j, body);
  const claimed = await prisma.importJob.updateMany({
    where: { id: j.id, status: 'UPLOADED' },
    data: { status: 'QUEUED', mapping: body.mapping, timezone: body.timezone, defaultProjectId: body.defaultProjectId ?? null, duplicateAction: body.duplicateAction },
  });
  if (!claimed.count) throw conflict('ALREADY_STARTED', 'This import has already been started.');
  await prisma.$executeRaw`SELECT pg_notify('ds_import', ${j.id})`;
  res.status(202).json({ id: j.id });
});

router.get('/', async (req, res) => {
  const imports = await prisma.importJob.findMany({
    where: { workspaceId: req.ctx.workspaceId }, orderBy: { createdAt: 'desc' }, take: 100,
    select: { id: true, fileName: true, status: true, totalRows: true, imported: true, updated: true, skipped: true, failed: true, createdAt: true, completedAt: true },
  });
  res.json({ imports });
});

router.get('/:id', async (req, res) => {
  const j = await job(req);
  const rows = await prisma.importRow.findMany({
    where: { jobId: j.id, OR: [{ status: { in: ['FAILED', 'SKIPPED'] } }, { message: { not: null } }] },
    orderBy: { rowNumber: 'asc' }, take: 500, select: { rowNumber: true, status: true, message: true, leadId: true },
  });
  const done = await prisma.importRow.count({ where: { jobId: j.id, status: { not: 'PENDING' } } });
  res.json({ ...j, mapping: undefined, processed: done, rows });
});

router.get('/:id/errors.csv', async (req, res) => {
  const j = await job(req);
  const rows = await prisma.importRow.findMany({ where: { jobId: j.id, status: { in: ['FAILED', 'SKIPPED'] } }, orderBy: { rowNumber: 'asc' } });
  await audit(prisma, req.ctx.workspaceId, req.ctx.userId, 'import.errors_exported', 'import', j.id, { rows: rows.length });
  res.type('text/csv').attachment('import-problems.csv').send(toCsv(
    ['Row', 'Result', 'Reason', ...j.headers],
    rows.map((r) => [r.rowNumber, r.status, r.message, ...j.headers.map((h) => (typeof r.raw[h] === 'object' ? r.raw[h].date : r.raw[h]))]),
  ));
});

export default router;
