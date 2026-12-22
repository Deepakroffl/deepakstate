import { parse as parseCsv } from 'csv-parse/sync';
import ExcelJS from 'exceljs';
import { prisma } from '../db.js';
import { badRequest, logError } from '../lib/errors.js';
import { parseSheetDate } from '../lib/dates.js';
import { intakeLead, normalizeLeadInput, leadProblems, findDuplicate } from './leads.js';
import { notify, managersFor } from './notify.js';
import { audit } from './audit.js';

export const MAX_ROWS = 5000;
export const MAX_COLUMNS = 100;
export const MAX_BYTES = 5 * 1024 * 1024;
export const FIELDS = ['name', 'phone', 'email', 'location', 'project', 'sourcePlatform', 'utmSource', 'utmMedium', 'utmCampaign', 'utmTerm', 'utmContent', 'landingUrl', 'receivedAt', 'externalLeadId'];

const ALIASES = {
  name: ['name', 'full name', 'fullname', 'customer name', 'lead name', 'client name'],
  phone: ['phone', 'phone number', 'mobile', 'mobile number', 'contact', 'contact number', 'whatsapp number'],
  email: ['email', 'email address', 'e mail', 'mail id', 'email id'],
  location: ['location', 'address', 'city', 'area', 'locality'],
  project: ['project', 'project name', 'property'],
  sourcePlatform: ['source', 'platform', 'source platform', 'lead source'],
  utmSource: ['utm source'], utmMedium: ['utm medium'], utmCampaign: ['utm campaign', 'campaign', 'campaign name'],
  utmTerm: ['utm term'], utmContent: ['utm content'],
  landingUrl: ['landing page', 'landing page url', 'page url', 'url', 'utm url', 'website url'],
  receivedAt: ['date', 'lead date', 'created time', 'created at', 'timestamp', 'date time', 'received', 'lead time'],
  externalLeadId: ['lead id', 'external lead id', 'external id', 'id'],
};

export function suggestMapping(headers) {
  const norm = (h) => h.toLowerCase().replace(/[_\-.]+/g, ' ').replace(/\s+/g, ' ').trim();
  const out = {};
  const used = new Set();
  for (const field of FIELDS) {
    for (const alias of ALIASES[field]) {
      const hit = headers.find((h) => !used.has(h) && norm(h) === alias);
      if (hit) {
        out[field] = hit;
        used.add(hit);
        break;
      }
    }
  }
  return out;
}

/** Total uncompressed size from the ZIP central directory, to reject decompression bombs. */
function zipInflatedSize(buf) {
  let total = 0;
  for (let i = buf.indexOf('PK\x01\x02', 0, 'latin1'); i !== -1 && i + 28 <= buf.length; i = buf.indexOf('PK\x01\x02', i + 4, 'latin1')) {
    total += buf.readUInt32LE(i + 24);
  }
  return total;
}

function cellValue(v) {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return { date: v.toISOString() };
  if (typeof v === 'object') {
    if (v.hyperlink) return String(v.text?.richText?.map((t) => t.text).join('') ?? v.text ?? v.hyperlink);
    if (v.richText) return v.richText.map((t) => t.text).join('');
    if ('result' in v) return cellValue(v.result);
    return '';
  }
  return String(v);
}

async function readTable(file) {
  const ext = file.originalname.toLowerCase().split('.').pop();
  const buf = file.buffer;
  if (!['csv', 'xlsx'].includes(ext)) throw badRequest('Upload a .csv or .xlsx file.');
  if (!buf.length) throw badRequest('The file is empty.');
  if (ext === 'xlsx') {
    if (buf.subarray(0, 4).toString('latin1') !== 'PK\x03\x04') throw badRequest('This is not a valid .xlsx file.');
    if (zipInflatedSize(buf) > 40 * 1024 * 1024) throw badRequest('The workbook is too large when unpacked.');
    const wb = new ExcelJS.Workbook();
    try {
      await wb.xlsx.load(buf);
    } catch {
      throw badRequest('This workbook could not be read.');
    }
    const sheet = wb.worksheets[0];
    if (!sheet) throw badRequest('The workbook has no sheets.');
    if (sheet.rowCount > MAX_ROWS + 1000) throw badRequest(`A file can contain at most ${MAX_ROWS} rows.`);
    const table = [];
    sheet.eachRow({ includeEmpty: false }, (row) => {
      const values = [];
      for (let c = 1; c <= Math.min(sheet.columnCount, MAX_COLUMNS + 1); c += 1) values.push(cellValue(row.getCell(c).value));
      table.push(values);
    });
    return table;
  }
  if (buf.includes(0)) throw badRequest('This is not a text CSV file. Save it as "CSV UTF-8".');
  try {
    return parseCsv(buf.toString('utf8'), { bom: true, relax_column_count: true, skip_empty_lines: true, max_record_size: 100_000 });
  } catch {
    throw badRequest('The CSV could not be parsed. Check for unmatched quotes.');
  }
}

export async function parseUpload(file) {
  const table = await readTable(file);
  const [head, ...body] = table;
  if (!head) throw badRequest('The file has no header row.');
  if (head.length > MAX_COLUMNS) throw badRequest(`A file can contain at most ${MAX_COLUMNS} columns.`);
  const seen = new Map();
  const headers = head.map((h, i) => {
    let name = String(typeof h === 'object' ? h.date : h).trim() || `Column ${i + 1}`;
    if (['__proto__', 'constructor', 'prototype'].includes(name)) name = `Column ${name}`;
    const n = (seen.get(name) ?? 0) + 1;
    seen.set(name, n);
    return n > 1 ? `${name} (${n})` : name;
  });
  const rows = body
    .map((r, i) => ({ rowNumber: i + 2, raw: Object.fromEntries(headers.map((h, c) => [h, r[c] ?? ''])), width: r.length }))
    .filter((r) => Object.values(r.raw).some((v) => v !== ''));
  if (!rows.length) throw badRequest('The file has no data rows.');
  if (rows.length > MAX_ROWS) throw badRequest(`A file can contain at most ${MAX_ROWS} rows.`);
  // Values beyond the header are kept rather than silently dropped.
  body.forEach((r, i) => {
    if (r.length <= headers.length) return;
    const row = rows.find((x) => x.rowNumber === i + 2);
    if (row) r.slice(headers.length).forEach((v, k) => { if (v !== '') row.raw[`Extra column ${headers.length + k + 1}`] = v; });
  });
  return { headers, rows: rows.map(({ rowNumber, raw }) => ({ rowNumber, raw })) };
}

const text = (v) => (v && typeof v === 'object' ? v.date.replace('T', ' ').slice(0, 19) : v);

/** Applies the column mapping to one raw row. */
export function mapRow(raw, { mapping, timezone, projectsByName, defaultProjectId }) {
  const get = (field) => (mapping[field] ? raw[mapping[field]] ?? '' : '');
  const data = Object.fromEntries(FIELDS.filter((f) => !['project', 'receivedAt'].includes(f)).map((f) => [f, text(get(f))]));
  const normalized = normalizeLeadInput(data);
  const { errors, warnings } = leadProblems(normalized);

  const projectName = String(text(get('project'))).trim();
  let projectId = defaultProjectId || null;
  if (projectName) {
    projectId = projectsByName.get(projectName.toLowerCase()) ?? null;
    if (!projectId) errors.push(`Unknown project "${projectName.slice(0, 80)}".`);
  } else if (!projectId) errors.push('No project: map a project column or choose a default project.');

  const dateValue = get('receivedAt');
  let receivedAt = null;
  if (dateValue !== '') {
    receivedAt = parseSheetDate(typeof dateValue === 'object' ? new Date(dateValue.date) : dateValue, timezone);
    if (!receivedAt) errors.push(`Date "${String(text(dateValue)).slice(0, 40)}" was not understood (use day/month/year).`);
  }

  const mapped = new Set(Object.values(mapping).filter(Boolean));
  const customFields = Object.fromEntries(
    Object.entries(raw).filter(([k, v]) => !mapped.has(k) && v !== '').map(([k, v]) => [k, text(v)]),
  );
  return { data, normalized, projectId, receivedAt, dateRaw: dateValue === '' ? null : String(text(dateValue)), customFields, errors, warnings };
}

export async function mappingContext(job, { mapping, timezone, defaultProjectId }) {
  const headers = new Set(job.headers);
  for (const [field, header] of Object.entries(mapping)) {
    if (header && (!FIELDS.includes(field) || !headers.has(header))) throw badRequest('The column mapping does not match this file.');
  }
  if (!mapping.name) throw badRequest('Map a column to Name.');
  if (!mapping.phone && !mapping.email) throw badRequest('Map a column to Phone or Email.');
  const projects = await prisma.project.findMany({ where: { workspaceId: job.workspaceId, status: { not: 'ARCHIVED' } } });
  if (defaultProjectId && !projects.some((p) => p.id === defaultProjectId)) throw badRequest('Default project not found.');
  return { mapping, timezone, defaultProjectId, projectsByName: new Map(projects.map((p) => [p.name.toLowerCase(), p.id])) };
}

export async function previewImport(job, options) {
  const ctx = await mappingContext(job, options);
  const rows = await prisma.importRow.findMany({ where: { jobId: job.id }, orderBy: { rowNumber: 'asc' } });
  const seen = new Map();
  const counts = { total: rows.length, valid: 0, invalid: 0, duplicate: 0 };
  const out = [];
  for (const row of rows) {
    const m = mapRow(row.raw, ctx);
    let status = m.errors.length ? 'invalid' : 'valid';
    let note = [...m.errors, ...m.warnings].join(' ');
    if (status === 'valid') {
      const key = `${m.projectId}|${m.normalized.phone ?? m.normalized.email}`;
      const existing = await findDuplicate(prisma, m.projectId, m.normalized);
      if (existing || seen.has(key)) {
        status = 'duplicate';
        note = `${existing ? 'Matches an existing lead.' : `Matches row ${seen.get(key)} in this file.`} ${note}`.trim();
      } else seen.set(key, row.rowNumber);
    }
    counts[status] += 1;
    if (out.length < 100 || (status !== 'valid' && out.length < 300)) {
      out.push({
        rowNumber: row.rowNumber, status, message: note,
        name: m.normalized.name, phone: m.normalized.phone ?? m.normalized.phoneRaw, email: m.normalized.email,
        source: m.normalized.sourcePlatform, campaign: m.normalized.utmCampaign,
        receivedAt: m.receivedAt, dateRaw: m.dateRaw,
      });
    }
  }
  return { counts, rows: out };
}

async function processRow(job, ctx, rowId) {
  await prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw`SELECT id FROM "ImportRow" WHERE id = ${rowId} AND status = 'PENDING' FOR UPDATE SKIP LOCKED`;
    if (!locked.length) return;
    const row = await tx.importRow.findUnique({ where: { id: rowId } });
    const m = mapRow(row.raw, ctx);
    if (m.errors.length) {
      await tx.importRow.update({ where: { id: rowId }, data: { status: 'FAILED', message: m.errors.join(' ') } });
      return;
    }
    const { outcome, lead } = await intakeLead(tx, {
      workspaceId: job.workspaceId, projectId: m.projectId, data: m.data, actorId: job.createdById, via: 'import',
      onDuplicate: job.duplicateAction, customFields: m.customFields, rawPayload: row.raw,
      receivedAt: m.receivedAt ?? undefined, dateRaw: m.dateRaw, notifyUser: false, assignmentReason: 'Automatic (spreadsheet import)',
    });
    const status = { created: 'IMPORTED', updated: 'UPDATED', skipped: 'SKIPPED' }[outcome];
    const message = outcome === 'skipped' ? 'Duplicate of an existing lead: skipped.'
      : outcome === 'updated' ? 'Existing lead updated; a new touchpoint was recorded.' : m.warnings.join(' ') || null;
    await tx.importRow.update({ where: { id: rowId }, data: { status, message, leadId: lead.id } });
  });
}

/** One summary per recipient instead of one notification per imported lead. */
async function summarise(tx, job) {
  const rows = await tx.importRow.findMany({ where: { jobId: job.id, status: 'IMPORTED' }, select: { leadId: true } });
  const leads = await tx.lead.findMany({ where: { id: { in: rows.map((r) => r.leadId) } }, include: { project: true } });
  const mine = new Map();
  const unassigned = new Map();
  for (const l of leads) {
    if (l.assigneeId) mine.set(l.assigneeId, (mine.get(l.assigneeId) ?? 0) + 1);
    else unassigned.set(l.projectId, { project: l.project, count: (unassigned.get(l.projectId)?.count ?? 0) + 1 });
  }
  for (const [userId, count] of mine) {
    await notify(tx, {
      workspaceId: job.workspaceId, userId, category: 'ASSIGNMENT', title: `${count} new lead${count > 1 ? 's' : ''} assigned to you`,
      body: 'Added by a spreadsheet import.', link: '/leads?stage=NEW', dedupeKey: `import:${job.id}`,
    });
  }
  for (const { project, count } of unassigned.values()) {
    for (const userId of await managersFor(tx, project)) {
      await notify(tx, {
        workspaceId: job.workspaceId, userId, category: 'ASSIGNMENT', title: 'Leads could not be assigned',
        body: `${count} imported lead(s) for ${project.name} are in the Unassigned queue.`,
        link: `/leads?assigneeId=unassigned&projectId=${project.id}`, dedupeKey: `import-unassigned:${job.id}:${project.id}`,
      });
    }
  }
}

/** Resumable: already-processed rows are skipped, so a crashed job can simply run again. */
export async function processImport(jobId) {
  const job = await prisma.importJob.findUnique({ where: { id: jobId } });
  if (!job || !['QUEUED', 'PROCESSING'].includes(job.status)) return;
  await prisma.importJob.update({ where: { id: jobId }, data: { status: 'PROCESSING' } });
  let ctx;
  try {
    ctx = await mappingContext(job, { mapping: job.mapping, timezone: job.timezone, defaultProjectId: job.defaultProjectId });
  } catch (e) {
    if (!e.status) throw e; // infrastructure problem: let the job retry
    await prisma.importJob.update({ where: { id: jobId }, data: { status: 'FAILED', error: e.message, completedAt: new Date() } });
    return;
  }
  const pending = await prisma.importRow.findMany({ where: { jobId, status: 'PENDING' }, orderBy: { rowNumber: 'asc' }, select: { id: true } });
  for (const { id } of pending) {
    try {
      await processRow(job, ctx, id);
    } catch (e) {
      logError('import row', e);
      await prisma.importRow.updateMany({
        where: { id, status: 'PENDING' }, data: { status: 'FAILED', message: e.status ? e.message : 'Unexpected error while saving this row.' },
      });
    }
  }
  await prisma.$transaction(async (tx) => {
    const groups = await tx.importRow.groupBy({ by: ['status'], where: { jobId }, _count: true });
    const n = Object.fromEntries(groups.map((g) => [g.status, g._count]));
    if (n.PENDING) return;
    const done = await tx.importJob.updateMany({
      where: { id: jobId, status: 'PROCESSING' },
      data: { status: 'COMPLETED', completedAt: new Date(), imported: n.IMPORTED ?? 0, updated: n.UPDATED ?? 0, skipped: n.SKIPPED ?? 0, failed: n.FAILED ?? 0 },
    });
    if (!done.count) return;
    await summarise(tx, job);
    await audit(tx, job.workspaceId, job.createdById, 'import.completed', 'import', jobId, n);
  });
}
