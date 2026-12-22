import { describe, it, expect } from 'vitest';
import { newWorkspace, invite, project, addLead, prisma, phone, unique } from './helpers.js';

async function team(agents, extra) {
  const owner = await newWorkspace();
  const p = await project(owner, extra);
  const people = [];
  for (let i = 0; i < agents; i += 1) people.push(await invite(owner, 'AGENT', [p.id]));
  return { owner, p, people };
}
const tally = async (projectId) => {
  const rows = await prisma.lead.groupBy({ by: ['assigneeId'], where: { projectId }, _count: true });
  return Object.fromEntries(rows.map((r) => [r.assigneeId, r._count]));
};

describe('assignment', () => {
  it('distributes evenly when workloads are equal', async () => {
    const { owner, p, people } = await team(3);
    for (let i = 0; i < 9; i += 1) await addLead(owner, p.id);
    const t = await tally(p.id);
    expect(people.map((x) => t[x.userId])).toEqual([3, 3, 3]);
  });

  it('keeps rotating when every lead is closed immediately (round-robin tie break)', async () => {
    const { owner, p } = await team(2);
    const chosen = [];
    for (let i = 0; i < 4; i += 1) {
      const id = await addLead(owner, p.id);
      chosen.push((await prisma.lead.findUnique({ where: { id } })).assigneeId);
      await owner.c.post(`/leads/${id}/stage`, { stage: 'LOST', lostReason: 'test' }).expect(200);
    }
    expect(chosen[0]).not.toBe(chosen[1]);
    expect(chosen.slice(2)).toEqual(chosen.slice(0, 2));
  });

  it('favours the least loaded member', async () => {
    const { owner, p, people } = await team(2);
    for (let i = 0; i < 3; i += 1) await addLead(owner, p.id, { assigneeId: people[0].userId });
    for (let i = 0; i < 3; i += 1) await addLead(owner, p.id);
    const t = await tally(p.id);
    expect([t[people[0].userId], t[people[1].userId]]).toEqual([3, 3]);
  });

  it('stays fair and within capacity under concurrent intake', async () => {
    const { owner, p, people } = await team(3, { capacity: 4 });
    const results = await Promise.all(Array.from({ length: 18 }, () => owner.c.post('/leads', { projectId: p.id, name: unique('C'), phone: phone() })));
    expect(results.map((r) => r.status)).toEqual(Array(18).fill(201));
    const t = await tally(p.id);
    expect(people.map((x) => t[x.userId])).toEqual([4, 4, 4]);
    expect(t.null).toBe(6);
  });

  it('does not create duplicates from concurrent identical submissions', async () => {
    const { owner, p } = await team(1);
    const body = { projectId: p.id, name: 'Twin', phone: phone() };
    const results = await Promise.all([1, 2, 3, 4].map(() => owner.c.post('/leads', body)));
    expect(results.map((r) => r.status).sort()).toEqual([201, 409, 409, 409]);
  });

  it('leaves a lead unassigned and tells the project manager when nobody is eligible', async () => {
    const owner = await newWorkspace();
    const manager = await invite(owner, 'MANAGER');
    const p = await project(owner, { managerId: manager.userId });
    const id = await addLead(owner, p.id);
    expect((await prisma.lead.findUnique({ where: { id } })).assigneeId).toBeNull();
    const notes = (await manager.c.get('/notifications')).body.items;
    expect(notes.some((x) => x.title === 'Lead could not be assigned')).toBe(true);
    expect((await owner.c.get('/leads?assigneeId=unassigned')).body.total).toBe(1);
  });

  it('records history on manual reassignment and notifies the new owner', async () => {
    const { owner, p, people } = await team(2);
    const id = await addLead(owner, p.id, { assigneeId: people[0].userId });
    await owner.c.post(`/leads/${id}/assign`, { assigneeId: people[1].userId }).expect(200);
    const lead = (await owner.c.get(`/leads/${id}`)).body;
    expect(lead.assignments).toHaveLength(2);
    expect(lead.assignments[0].changedById).toBe(owner.userId);
    expect((await people[1].c.get('/notifications')).body.items[0].title).toBe('Lead reassigned to you');
    await people[0].c.get(`/leads/${id}`).expect(404);
  });

  it('requires a choice before removing a member from a project', async () => {
    const { owner, p, people } = await team(2);
    await addLead(owner, p.id, { assigneeId: people[0].userId });
    await owner.c.post(`/projects/${p.id}/members/${people[0].userId}/remove`, {}).expect(409);
    await owner.c.post(`/projects/${p.id}/members/${people[0].userId}/remove`, { leadAction: 'reassign' }).expect(200);
    expect((await tally(p.id))[people[1].userId]).toBe(1);
  });
});
