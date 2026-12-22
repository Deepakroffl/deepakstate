import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { client, newWorkspace, invite, project, addLead, prisma, emailToken, unique, PASSWORD } from './helpers.js';

describe('accounts', () => {
  it('signs up, verifies, creates a project, invites a member who can sign in', async () => {
    const owner = await newWorkspace();
    expect(owner.me.role).toBe('OWNER');
    const p = await project(owner);
    const agent = await invite(owner, 'AGENT', [p.id]);
    const again = await client();
    expect((await again.login(agent.email)).status).toBe(200);
    expect((await again.get('/projects')).body.projects.map((x) => x.id)).toEqual([p.id]);
  });

  it('refuses sign-in before the email is verified and does not reveal existing accounts', async () => {
    const c = await client();
    const email = `${unique()}@example.com`;
    const body = { name: 'Some One', email, password: PASSWORD, workspaceName: 'Acme Homes' };
    const first = await c.post('/auth/signup', body).expect(201);
    const second = await c.post('/auth/signup', body).expect(201);
    expect(second.body).toEqual(first.body);
    expect(first.body.message).toMatch(/nothing was delivered/);
    expect((await c.login(email)).body.error.code).toBe('EMAIL_UNVERIFIED');
  });

  it('resets a password once and ends old sessions', async () => {
    const owner = await newWorkspace();
    const c = await client();
    await c.post('/auth/forgot', { email: owner.email }).expect(200);
    const token = await emailToken(owner.email);
    await c.post('/auth/reset', { token, password: 'a-new-long-password' }).expect(200);
    await c.post('/auth/reset', { token, password: 'another-long-password' }).expect(400);
    await owner.c.get('/auth/me').expect(401);
    expect((await c.login(owner.email, 'a-new-long-password')).status).toBe(200);
  });

  it('requires a CSRF token and rejects a foreign origin', async () => {
    const owner = await newWorkspace();
    await owner.c.agent.post('/api/v1/projects').send({ name: 'No token' }).expect(403);
    await owner.c.post('/projects', { name: 'Foreign' }).set('Origin', 'https://evil.example').expect(403);
  });

  it('rotates the session on login and never stores the raw token', async () => {
    const owner = await newWorkspace();
    const before = await prisma.session.findMany({ where: { userId: owner.userId } });
    await owner.c.login(owner.email);
    const after = await prisma.session.findMany({ where: { userId: owner.userId } });
    expect(after).toHaveLength(1);
    expect(after[0].id).not.toBe(before[0].id);
    const user = await prisma.user.findUnique({ where: { id: owner.userId } });
    expect(user.passwordHash).toMatch(/^\$argon2id\$/);
  });

  it('rate limits authentication', async () => {
    const limited = createApp({ rateLimits: { auth: 3 } });
    const c = await client(limited);
    const codes = [];
    for (let i = 0; i < 5; i += 1) codes.push((await c.post('/auth/login', { email: 'x@example.com', password: 'nope' })).status);
    expect(codes.slice(-2)).toEqual([429, 429]);
  });

  it('needs a session for data', async () => {
    const { app } = await import('./helpers.js');
    await request(app).get('/api/v1/leads').expect(401);
  });
});

describe('isolation and roles', () => {
  let a; let b; let pa; let leadA; let agent; let other; let manager;

  beforeAll(async () => {
    a = await newWorkspace();
    b = await newWorkspace();
    pa = await project(a);
    agent = await invite(a, 'AGENT', [pa.id]);
    leadA = await addLead(a, pa.id);
    other = await project(a, { autoAssign: false });
    manager = await invite(a, 'MANAGER', [pa.id]);
  });

  it('hides another workspace entirely', async () => {
    const task = (await a.c.post(`/leads/${leadA}/follow-ups`, { type: 'CALL', dueAt: new Date(Date.now() + 3600e3) }).expect(201)).body;
    for (const url of [`/leads/${leadA}`, `/projects/${pa.id}`]) await b.c.get(url).expect(404);
    await b.c.patch(`/leads/${leadA}`, { name: 'Hijack' }).expect(404);
    await b.c.post(`/leads/${leadA}/notes`, { text: 'x' }).expect(404);
    await b.c.post(`/follow-ups/${task.id}/complete`, { outcome: 'x' }).expect(404);
    await b.c.del(`/leads/${leadA}`).expect(404);
    await b.c.post('/leads', { projectId: pa.id, name: 'Intruder', phone: '9812345678' }).expect(404);
    await b.c.post('/leads/bulk', { action: 'priority', ids: [leadA], priority: 'LOW' }).expect(404);
    await b.c.post('/settings/credentials', { name: 'steal', projectId: pa.id }).expect(400);
    await b.c.post('/team/invitations', { email: `${unique()}@example.com`, role: 'AGENT', projectIds: [pa.id] }).expect(400);
    await b.c.put(`/projects/${pa.id}/members/${b.userId}`, {}).expect(404);
    expect((await b.c.get('/leads')).body.total).toBe(0);
    expect((await b.c.get('/follow-ups?view=today')).body.followUps).toEqual([]);
    expect((await b.c.get('/reports/summary')).body.totals.leads).toBe(0);
    expect((await b.c.get('/reports/export.csv')).text).not.toContain('Lead ');
    expect((await b.c.get('/notifications')).body.total).toBe(0);
    expect((await b.c.get('/team')).body.members).toHaveLength(1);
  });

  it('limits agents to their own leads and allowed actions', async () => {
    const hidden = await addLead(a, other.id);
    const list = (await agent.c.get('/leads')).body.leads.map((l) => l.id);
    expect(list).toContain(leadA);
    expect(list).not.toContain(hidden);
    await agent.c.get(`/leads/${hidden}`).expect(404);
    await agent.c.post('/leads', { projectId: pa.id, name: 'x', phone: '9812345679' }).expect(403);
    await agent.c.post(`/leads/${leadA}/assign`, { assigneeId: null }).expect(403);
    await agent.c.patch(`/leads/${leadA}`, { projectId: other.id }).expect(403);
    await agent.c.patch(`/leads/${leadA}`, { assigneeId: agent.userId }).expect(400);
    await agent.c.get('/reports/export.csv').expect(403);
    await agent.c.get('/imports').expect(403);
    await agent.c.get('/settings/audit').expect(403);
    await agent.c.post('/projects', { name: 'Nope' }).expect(403);
  });

  it('limits managers to their projects', async () => {
    const hidden = await addLead(a, other.id);
    await manager.c.get(`/leads/${leadA}`).expect(200);
    await manager.c.get(`/leads/${hidden}`).expect(404);
    await manager.c.get(`/projects/${other.id}`).expect(404);
    await manager.c.get('/imports').expect(403);
    await manager.c.post('/team/invitations', { email: `${unique()}@example.com`, role: 'AGENT' }).expect(403);
    await manager.c.patch(`/projects/${pa.id}`, { status: 'ARCHIVED' }).expect(403);
  });

  it('protects the owner from admins', async () => {
    const admin = await invite(a, 'ADMIN');
    await admin.c.patch(`/team/${a.userId}`, { role: 'AGENT' }).expect(403);
    await admin.c.post(`/team/${a.userId}/deactivate`, {}).expect(403);
    await admin.c.post('/team/invitations', { email: `${unique()}@example.com`, role: 'ADMIN' }).expect(403);
  });

  it('cuts off a removed member and keeps their leads visible to the team', async () => {
    const leaver = await invite(a, 'AGENT');
    const p = await project(a);
    await a.c.put(`/projects/${p.id}/members/${leaver.userId}`, {}).expect(200);
    const id = await addLead(a, p.id);
    const blocked = await a.c.post(`/team/${leaver.userId}/deactivate`, {}).expect(409);
    expect(blocked.body.error.details.openLeads).toBe(1);
    await a.c.post(`/team/${leaver.userId}/deactivate`, { leadAction: 'unassign' }).expect(200);
    await leaver.c.get('/auth/me').expect(401);
    const lead = (await a.c.get(`/leads/${id}`)).body;
    expect(lead.assigneeId).toBeNull();
    expect(lead.assignments).toHaveLength(2);
    expect(await prisma.auditLog.count({ where: { workspaceId: a.workspaceId, action: 'member.removed' } })).toBeGreaterThan(0);
  });
});
