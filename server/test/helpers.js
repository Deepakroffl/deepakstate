import request from 'supertest';
import { createApp } from '../src/app.js';
import { prisma } from '../src/db.js';

export { prisma };
export const app = createApp({ rateLimits: { auth: 100000, api: 100000, inbound: 100000 } });
export const PASSWORD = 'correct-horse-battery';
let n = 0;
export const unique = (p = 'u') => `${p}${Date.now().toString(36)}${(n += 1)}`;

/** A browser-like client: keeps cookies and sends the CSRF header. */
export async function client(target = app) {
  const agent = request.agent(target);
  let csrf;
  const refresh = async () => { csrf = (await agent.get('/api/v1/auth/csrf')).body.token; };
  await refresh();
  const send = (method) => (url, body) => {
    const r = agent[method](`/api/v1${url}`).set('x-csrf-token', csrf);
    return body === undefined ? r : r.send(body);
  };
  return {
    agent, refresh, token: () => csrf,
    get: (url) => agent.get(`/api/v1${url}`),
    post: send('post'), patch: send('patch'), put: send('put'), del: send('delete'),
    async login(email, password = PASSWORD) {
      const r = await send('post')('/auth/login', { email, password });
      await refresh();
      return r;
    },
  };
}

export const tokenFrom = (url) => /#token=([\w-]+)/.exec(url)[1];

/** Signs up an owner, which also signs them in. */
export async function newWorkspace() {
  const email = `${unique('owner')}@example.com`;
  const c = await client();
  await c.post('/auth/signup', { name: 'Owner Person', email, password: PASSWORD, workspaceName: unique('ws') }).expect(201);
  await c.refresh();
  const me = (await c.get('/auth/me').expect(200)).body;
  return { c, email, me, workspaceId: me.workspace.id, userId: me.user.id };
}

export async function invite(owner, role, projectIds = []) {
  const email = `${unique(role.toLowerCase())}@example.com`;
  const sent = (await owner.c.post('/team/invitations', { email, role, projectIds }).expect(201)).body;
  const c = await client();
  await c.post('/auth/accept-invite', { token: tokenFrom(sent.inviteUrl), name: `${role} ${unique('p')}`, password: PASSWORD }).expect(200);
  await c.refresh();
  const me = (await c.get('/auth/me').expect(200)).body;
  return { c, email, userId: me.user.id };
}

export const project = async (owner, extra = {}) => (await owner.c.post('/projects', { name: unique('Project '), ...extra }).expect(201)).body;

let phoneSeq = 0;
export const phone = () => `98${String(10000000 + (phoneSeq += 1)).slice(-8)}`;
export const addLead = async (actor, projectId, extra = {}) => (await actor.c.post('/leads', { projectId, name: unique('Lead '), phone: phone(), ...extra }).expect(201)).body.id;
