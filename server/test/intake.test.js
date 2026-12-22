import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import ExcelJS from 'exceljs';
import { app, newWorkspace, invite, project, prisma } from './helpers.js';
import { processImport } from '../src/services/imports.js';
import { parseSheetDate } from '../src/lib/dates.js';
import { normalizePhone } from '../src/lib/phone.js';
import { csvCell } from '../src/lib/csv.js';
import { hmac } from '../src/lib/crypto.js';

describe('parsing', () => {
  it('reads sheet dates as Asia/Kolkata, day first', () => {
    for (const v of ['21/12/2026 14:30', '21-12-2026 2:30 pm', '2026-12-21 14:30:00', '21 Dec 2026 14:30', '21/12/2026 14:30 IST', new Date(Date.UTC(2026, 11, 21, 14, 30))]) {
      expect(parseSheetDate(v, 'Asia/Kolkata')?.toISOString(), String(v)).toBe('2026-12-21T09:00:00.000Z');
    }
    expect(parseSheetDate('2026-12-21T14:30:00+05:30', 'UTC').toISOString()).toBe('2026-12-21T09:00:00.000Z');
    expect(parseSheetDate('05/01/2027', 'Asia/Kolkata').toISOString()).toBe('2027-01-04T18:30:00.000Z');
    expect(parseSheetDate('31/02/2026', 'Asia/Kolkata')).toBeNull();
    expect(parseSheetDate('soon', 'Asia/Kolkata')).toBeNull();
  });
  it('normalises phones to E.164 with India as default', () => {
    expect(normalizePhone('098765 43210')).toBe('+919876543210');
    expect(normalizePhone('919876543210')).toBe('+919876543210');
    expect(normalizePhone('p:+919876543210')).toBe('+919876543210');
    expect(normalizePhone('+1 (415) 555-2671')).toBe('+14155552671');
    expect(normalizePhone('12345')).toBeNull();
  });
  it('neutralises spreadsheet formulas', () => {
    for (const v of ['=1+1', '+1', '-2', '@SUM(A1)', '\t=x', '  =x']) expect(csvCell(v).startsWith('"\'')).toBe(true);
    expect(csvCell('Ravi "R"')).toBe('"Ravi ""R"""');
  });
});

describe('spreadsheet import', () => {
  let owner; let p; let agent;
  beforeAll(async () => {
    owner = await newWorkspace();
    p = await project(owner, { name: 'Lake View' });
    agent = await invite(owner, 'AGENT', [p.id]);
  });

  const upload = (name, buffer) => owner.c.agent.post('/api/v1/imports').set('x-csrf-token', owner.c.token()).attach('file', buffer, name);
  const run = async (id, mapping, duplicateAction, extra = {}) => {
    await owner.c.post(`/imports/${id}/commit`, { mapping, duplicateAction, defaultProjectId: p.id, ...extra }).expect(202);
    await processImport(id);
    return (await owner.c.get(`/imports/${id}`).expect(200)).body;
  };

  const csv = [
    'Full Name,Mobile,Email,Lead Date,Landing Page,UTM Campaign,Budget',
    'Asha,9876500001,asha@example.com,21/12/2026 14:30,https://x.in/?utm_source=facebook&utm_medium=cpc&utm_campaign=url-camp,Explicit,80L',
    ',9876500002,,21/12/2026,,,',
    'No Contact,123,,21/12/2026,,,',
    'Bad Date,9876500003,,not a date,,,',
    'Asha Again,+91 98765 00001,,22/12/2026 10:00,https://x.in/?utm_source=google,Second,90L',
  ].join('\n');

  let mapping;
  it('maps columns, previews and reports each bad row', async () => {
    const up = (await upload('leads.csv', Buffer.from(csv)).expect(201)).body;
    mapping = up.suggestedMapping;
    expect(mapping).toMatchObject({ name: 'Full Name', phone: 'Mobile', receivedAt: 'Lead Date', landingUrl: 'Landing Page' });
    const preview = (await owner.c.post(`/imports/${up.id}/preview`, { mapping, defaultProjectId: p.id }).expect(200)).body;
    expect(preview.counts).toEqual({ total: 5, valid: 1, invalid: 3, duplicate: 1 });
    expect(await prisma.lead.count({ where: { projectId: p.id } })).toBe(0);

    const result = await run(up.id, mapping, 'skip');
    expect(result).toMatchObject({ status: 'COMPLETED', imported: 1, skipped: 1, failed: 3 });
    const messages = Object.fromEntries(result.rows.map((r) => [r.rowNumber, r.message]));
    expect(messages[3]).toMatch(/Name is missing/);
    expect(messages[4]).toMatch(/Phone number is not valid/);
    expect(messages[5]).toMatch(/was not understood/);

    const lead = await prisma.lead.findFirst({ where: { projectId: p.id }, include: { touchpoints: true } });
    expect(lead).toMatchObject({ phone: '+919876500001', phoneRaw: '9876500001', utmSource: 'facebook', utmMedium: 'cpc', utmCampaign: 'Explicit', sourceDateRaw: '21/12/2026 14:30', assigneeId: agent.userId });
    expect(lead.sourceReceivedAt.toISOString()).toBe('2026-12-21T09:00:00.000Z');
    expect(lead.landingUrl).toBe('https://x.in/?utm_source=facebook&utm_medium=cpc&utm_campaign=url-camp');
    expect(lead.customFields).toEqual({ Budget: '80L' });
    expect(lead.rawPayload.Mobile).toBe('9876500001');
  });

  it('updates a duplicate on request, keeping first touch and history, from XLSX too', async () => {
    const wb = new ExcelJS.Workbook();
    const sheet = wb.addWorksheet('Leads');
    sheet.addRow(['Name', 'Phone', 'Date', 'UTM Source', 'Budget']);
    sheet.addRow(['Asha R', 9876500001, new Date(Date.UTC(2026, 11, 22, 18, 0)), 'google', '1Cr']);
    const up = (await upload('more.xlsx', Buffer.from(await wb.xlsx.writeBuffer())).expect(201)).body;
    const result = await run(up.id, up.suggestedMapping.utmSource ? up.suggestedMapping : { ...up.suggestedMapping, utmSource: 'UTM Source' }, 'update');
    expect(result).toMatchObject({ updated: 1, imported: 0 });
    expect(await prisma.lead.count({ where: { projectId: p.id } })).toBe(1);
    const lead = await prisma.lead.findFirst({ where: { projectId: p.id }, include: { touchpoints: { orderBy: { occurredAt: 'asc' } }, activities: true } });
    expect(lead.name).toBe('Asha R');
    expect(lead.utmSource).toBe('facebook');
    expect(lead.touchpoints.map((t) => [t.isFirst, t.utmSource])).toEqual([[true, 'facebook'], [false, 'google']]);
    expect(lead.touchpoints[1].occurredAt.toISOString()).toBe('2026-12-22T12:30:00.000Z');
    const change = lead.activities.find((a) => a.type === 'TOUCHPOINT').data.changes;
    expect(change.name).toEqual({ from: 'Asha', to: 'Asha R' });
    expect(change['custom:Budget']).toEqual({ from: '80L', to: '1Cr' });
  });

  it('sends one summary notification per agent and exports failures safely', async () => {
    const up = (await upload('bulk.csv', Buffer.from('Name,Phone\n=HYPERLINK(1),123\nB,9876500011\nC,9876500012\nD,9876500013'))).body;
    await run(up.id, up.suggestedMapping, 'skip');
    const notes = await prisma.notification.findMany({ where: { userId: agent.userId, dedupeKey: { startsWith: `import:${up.id}` } } });
    expect(notes).toHaveLength(1);
    expect(notes[0].title).toBe('3 new leads assigned to you');
    const errors = (await owner.c.get(`/imports/${up.id}/errors.csv`)).text;
    expect(errors).toContain(`"'=HYPERLINK(1)"`);
    await owner.c.post(`/imports/${up.id}/commit`, { mapping: up.suggestedMapping, duplicateAction: 'skip', defaultProjectId: p.id }).expect(409);
  });

  it('rejects unsafe or oversized files', async () => {
    await upload('run.exe', Buffer.from('MZ')).expect(400);
    await upload('fake.xlsx', Buffer.from('not a zip')).expect(400);
    await upload('binary.csv', Buffer.from([0x4d, 0x5a, 0, 0])).expect(400);
    await upload('big.csv', Buffer.alloc(6 * 1024 * 1024, 'a')).expect(400);
  });

  it('exports leads with formulas neutralised', async () => {
    await owner.c.post('/leads', { projectId: p.id, name: '=cmd|calc', phone: '9876500099' }).expect(201);
    const text = (await owner.c.get('/reports/export.csv').expect(200)).text;
    expect(text).toContain(`"'=cmd|calc"`);
    expect(await prisma.auditLog.count({ where: { workspaceId: owner.workspaceId, action: 'leads.exported' } })).toBe(1);
  });
});

describe('inbound webhook', () => {
  let owner; let p; let key;
  beforeAll(async () => {
    owner = await newWorkspace();
    p = await project(owner);
    await invite(owner, 'AGENT', [p.id]);
    key = (await owner.c.post('/settings/credentials', { name: 'Sheet', projectId: p.id }).expect(201)).body;
  });

  const signed = (body, secret = key.secret, ts = Math.floor(Date.now() / 1000)) => {
    const raw = JSON.stringify(body);
    return request(app).post('/api/v1/inbound/leads').set('Content-Type', 'application/json')
      .set('x-ds-key', key.keyId).set('x-ds-timestamp', String(ts)).set('x-ds-signature', hmac(secret, `${ts}.${raw}`)).send(raw);
  };

  it('stores no plaintext secret', async () => {
    const row = await prisma.apiCredential.findUnique({ where: { id: key.keyId } });
    expect(JSON.stringify(row)).not.toContain(key.secret);
  });

  it('accepts signed requests once and records repeat inquiries', async () => {
    const body = { name: 'Web Lead', phone: '9876511111', external_id: 'fb-1', source: 'Meta', custom: { bhk: '3' } };
    const first = await signed(body).expect(201);
    expect(first.body.assigned).toBe(true);
    const replay = await signed(body).expect(200);
    expect(replay.body).toMatchObject({ replayed: true, leadId: first.body.leadId });
    const repeat = await signed({ ...body, external_id: 'fb-2', source: 'Google' }).expect(200);
    expect(repeat.body.outcome).toBe('updated');
    expect(await prisma.lead.count({ where: { projectId: p.id } })).toBe(1);
    expect(await prisma.touchpoint.count({ where: { leadId: first.body.leadId } })).toBe(2);
  });

  it('handles concurrent retries without duplicates', async () => {
    const body = { name: 'Retry', phone: '9876522222', external_id: 'r-1' };
    const results = await Promise.all([1, 2, 3, 4].map(() => signed(body)));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(await prisma.lead.count({ where: { phone: '+919876522222' } })).toBe(1);
  });

  it('rejects bad signatures, old timestamps and revoked keys; accepts bearer', async () => {
    const body = { name: 'X', phone: '9876533333' };
    await signed(body, 'wrong').expect(401);
    await signed(body, key.secret, Math.floor(Date.now() / 1000) - 3600).expect(401);
    await request(app).post('/api/v1/inbound/leads').send(body).expect(401);
    await request(app).post('/api/v1/inbound/leads').set('Authorization', `Bearer ${key.keyId}.${key.secret}`).send(body).expect(201);
    await owner.c.del(`/settings/credentials/${key.keyId}`).expect(200);
    await signed(body).expect(401);
  });
});
