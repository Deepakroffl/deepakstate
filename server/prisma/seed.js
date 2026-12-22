// DEVELOPMENT ONLY. Creates an obviously fictional workspace so the screens have something to show.
import { randomBytes } from 'node:crypto';
import { prisma } from '../src/db.js';
import { hashPassword } from '../src/lib/crypto.js';
import { intakeLead } from '../src/services/leads.js';
import { scheduleFollowUp } from '../src/services/followups.js';

if (process.env.NODE_ENV === 'production') throw new Error('The development seed must not run in production.');

const email = 'owner@demo.invalid';
if (await prisma.user.findUnique({ where: { email } })) {
  console.log('Demo data already exists; nothing changed.');
  process.exit(0);
}
const password = process.env.SEED_PASSWORD || `Demo-${randomBytes(9).toString('base64url')}`;
const passwordHash = await hashPassword(password);
const workspace = await prisma.workspace.create({ data: { name: 'DEMO Realty (sample data)' } });

async function person(address, name, role) {
  const user = await prisma.user.create({ data: { email: address, name, passwordHash, emailVerifiedAt: new Date() } });
  await prisma.membership.create({ data: { workspaceId: workspace.id, userId: user.id, role } });
  return user;
}
const owner = await person(email, 'Demo Owner', 'OWNER');
const manager = await person('manager@demo.invalid', 'Demo Manager', 'MANAGER');
const agents = [await person('agent1@demo.invalid', 'Demo Agent One', 'AGENT'), await person('agent2@demo.invalid', 'Demo Agent Two', 'AGENT')];
const project = await prisma.project.create({
  data: { workspaceId: workspace.id, name: 'Sample Heights (demo)', location: 'Fictional Road, Chennai', managerId: manager.id },
});
await prisma.projectMember.create({ data: { projectId: project.id, userId: manager.id, receivesLeads: false } });
for (const a of agents) await prisma.projectMember.create({ data: { projectId: project.id, userId: a.id } });

const hour = 3600_000;
const sources = [['Facebook', 'facebook', 'launch'], ['Google', 'google', 'search-2bhk'], ['Walk-in', null, null]];
for (let i = 0; i < 9; i += 1) {
  const [source, utmSource, utmCampaign] = sources[i % 3];
  await prisma.$transaction(async (tx) => {
    const { lead } = await intakeLead(tx, {
      workspaceId: workspace.id, projectId: project.id, via: 'seed', actorId: owner.id,
      data: { name: `Sample Lead ${i + 1}`, email: `lead${i + 1}@demo.invalid`, sourcePlatform: source, utmSource, utmCampaign },
      receivedAt: new Date(Date.now() - i * 20 * hour),
    });
    if (i % 2 === 0) {
      const fresh = await tx.lead.findUnique({ where: { id: lead.id } });
      await scheduleFollowUp(tx, fresh, workspace, { type: i === 4 ? 'SITE_VISIT' : 'CALL', dueAt: new Date(Date.now() + (i + 2) * hour) }, owner.id);
    }
  });
}
console.log(`Demo workspace created. Sign in as ${email} (also manager@ / agent1@ / agent2@demo.invalid).\nPassword for all: ${password}`);
await prisma.$disconnect();
