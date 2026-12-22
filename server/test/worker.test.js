import { describe, it, expect } from 'vitest';
import { newWorkspace, invite, project, addLead, prisma } from './helpers.js';
import { startWorker } from '../src/jobs.js';
import { processImport } from '../src/services/imports.js';

describe('background worker (real pg-boss)', () => {
  it('fires a due reminder and processes a queued import without the web process doing it', async () => {
    const owner = await newWorkspace();
    const p = await project(owner);
    const agent = await invite(owner, 'AGENT', [p.id]);
    const lead = await addLead(owner, p.id);
    const task = (await agent.c.post(`/leads/${lead}/follow-ups`, { type: 'CALL', dueAt: new Date(Date.now() + 2000) }).expect(201)).body;
    const job = await prisma.importJob.create({
      data: {
        workspaceId: owner.workspaceId, createdById: owner.userId, fileName: 'w.csv', headers: ['Name', 'Phone'], status: 'QUEUED',
        mapping: { name: 'Name', phone: 'Phone' }, timezone: 'Asia/Kolkata', defaultProjectId: p.id, duplicateAction: 'skip', totalRows: 1,
        rows: { create: [{ rowNumber: 2, raw: { Name: 'Queued', Phone: '9876544444' } }] },
      },
    });
    await new Promise((r) => setTimeout(r, 2500));
    const worker = await startWorker();
    try {
      const deadline = Date.now() + 40000;
      let note; let status;
      while (Date.now() < deadline && !(note && status === 'COMPLETED')) {
        note = await prisma.notification.findFirst({ where: { userId: agent.userId, title: 'Follow-up due now', leadId: task.leadId } });
        status = (await prisma.importJob.findUnique({ where: { id: job.id } })).status;
        await new Promise((r) => setTimeout(r, 500));
      }
      expect(note).toBeTruthy();
      expect(status).toBe('COMPLETED');
    } finally {
      await worker.stop();
    }
  });

  it('marks an import failed, not retrying forever, when its project disappears', async () => {
    const owner = await newWorkspace();
    const job = await prisma.importJob.create({
      data: { workspaceId: owner.workspaceId, createdById: owner.userId, fileName: 'x.csv', headers: ['Name', 'Phone'], status: 'QUEUED', mapping: { name: 'Name', phone: 'Phone' }, timezone: 'Asia/Kolkata', defaultProjectId: '00000000-0000-0000-0000-000000000000', duplicateAction: 'skip' },
    });
    await processImport(job.id);
    expect((await prisma.importJob.findUnique({ where: { id: job.id } })).status).toBe('FAILED');
  });
});
