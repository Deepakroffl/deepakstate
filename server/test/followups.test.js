import { describe, it, expect, beforeAll } from 'vitest';
import { newWorkspace, invite, project, addLead, prisma } from './helpers.js';
import { processDueReminders, fireReminder } from '../src/services/reminders.js';
import { deliverPending } from '../src/services/delivery.js';
import { afterQuietHours, mergePrefs } from '../src/services/notify.js';

const HOUR = 3600e3;
const inHours = (h) => new Date(Date.now() + h * HOUR);
const at = (date, minutes) => new Date(date.getTime() + minutes * 60e3);
const titles = async (userId, leadId) => (await prisma.notification.findMany({ where: { userId, leadId }, orderBy: { createdAt: 'asc' } })).map((n) => n.title);

describe('follow-ups, visits and reminders', () => {
  let owner; let manager; let agent; let p;
  beforeAll(async () => {
    owner = await newWorkspace();
    manager = await invite(owner, 'MANAGER');
    p = await project(owner, { managerId: manager.userId });
    agent = await invite(owner, 'AGENT', [p.id]);
  });

  const schedule = async (leadId, type, dueAt) => (await agent.c.post(`/leads/${leadId}/follow-ups`, { type, dueAt }).expect(201)).body;

  it('delivers each reminder once, even when run repeatedly and in parallel', async () => {
    const lead = await addLead(owner, p.id, { assigneeId: agent.userId });
    const task = await schedule(lead, 'CALL', inHours(2));
    const later = at(new Date(task.dueAt), 1);
    await Promise.all([processDueReminders(later), processDueReminders(later), processDueReminders(later)]);
    await processDueReminders(later);
    const t = await titles(agent.userId, lead);
    expect(t.filter((x) => x === 'Follow-up due now')).toHaveLength(1);
    // The "coming up" reminder is pointless once the task is due, so it is dropped.
    expect(t).not.toContain('Follow-up coming up');
  });

  it('sends the early reminder, then one escalation to the project manager only', async () => {
    const lead = await addLead(owner, p.id, { assigneeId: agent.userId });
    const task = await schedule(lead, 'CALL', inHours(3));
    const due = new Date(task.dueAt);
    await processDueReminders(at(due, -10));
    expect(await titles(agent.userId, lead)).toContain('Follow-up coming up');
    await processDueReminders(at(due, 90));
    await processDueReminders(at(due, 600));
    expect((await titles(manager.userId, lead)).filter((x) => x === 'Overdue follow-up')).toHaveLength(1);
    expect(await titles(agent.userId, lead)).not.toContain('Overdue follow-up');
    expect(await titles(owner.userId, lead)).not.toContain('Overdue follow-up');
  });

  it('does not fire stale reminders after completion, cancellation or rescheduling', async () => {
    const lead = await addLead(owner, p.id, { assigneeId: agent.userId });
    const done = await schedule(lead, 'CALL', inHours(2));
    const cancelled = await schedule(lead, 'EMAIL', inHours(2));
    const moved = await schedule(lead, 'MEETING', inHours(2));
    const stale = await prisma.reminder.findFirst({ where: { followUpId: moved.id, kind: 'DUE' } });
    await agent.c.post(`/follow-ups/${done.id}/complete`, { outcome: 'Spoke' }).expect(200);
    await agent.c.post(`/follow-ups/${cancelled.id}/cancel`, {}).expect(200);
    await agent.c.patch(`/follow-ups/${moved.id}`, { dueAt: inHours(48) }).expect(200);
    expect(await fireReminder(stale.id, inHours(3))).toBe('already-handled');
    await processDueReminders(inHours(5));
    expect(await titles(agent.userId, lead)).not.toContain('Follow-up due now');
    await processDueReminders(inHours(49));
    expect((await titles(agent.userId, lead)).filter((x) => x === 'Follow-up due now')).toHaveLength(1);
  });

  it('re-checks the task even if a reminder row was left pending', async () => {
    const lead = await addLead(owner, p.id, { assigneeId: agent.userId });
    const task = await schedule(lead, 'CALL', inHours(2));
    await prisma.followUp.update({ where: { id: task.id }, data: { dueAt: inHours(30) } });
    const r = await prisma.reminder.findFirst({ where: { followUpId: task.id, kind: 'DUE' } });
    expect(await fireReminder(r.id, inHours(3))).toBe('stale');
  });

  it('treats a site visit as high priority, alerts the agent and shows it in the right agenda', async () => {
    const lead = await addLead(owner, p.id, { assigneeId: agent.userId });
    const other = await invite(owner, 'AGENT', [p.id]);
    const task = await schedule(lead, 'SITE_VISIT', inHours(72));
    expect(task.priority).toBe('HIGH');
    expect(await titles(agent.userId, lead)).toContain('Site visit scheduled');
    const detail = (await agent.c.get(`/leads/${lead}`)).body;
    expect(detail.stage).toBe('VISIT_SCHEDULED');
    expect(detail.priority).toBe('HIGH');
    expect(detail.nextVisitAt).toBe(task.dueAt);
    expect((await agent.c.get('/follow-ups?view=visits')).body.followUps.map((f) => f.id)).toContain(task.id);
    expect((await other.c.get('/follow-ups?view=visits')).body.followUps).toEqual([]);
    expect((await manager.c.get('/reports/dashboard')).body.visits.map((v) => v.id)).toContain(task.id);
    const due = new Date(task.dueAt);
    await processDueReminders(at(due, -23 * 60));
    await processDueReminders(at(due, -30));
    const t = await titles(agent.userId, lead);
    expect(t).toContain('Site visit in 24 hours');
    expect(t).toContain('Site visit in 1 hour');
    const next = { type: 'CALL', dueAt: inHours(96) };
    await agent.c.post(`/follow-ups/${task.id}/complete`, { outcome: 'Liked it', next }).expect(200);
    const after = (await agent.c.get(`/leads/${lead}`)).body;
    expect(after.stage).toBe('VISIT_COMPLETED');
    expect(after.nextVisitAt).toBeNull();
    expect(after.nextFollowUpAt).toBe(next.dueAt.toISOString());
    expect(after.activities.map((a) => a.type)).toEqual(expect.arrayContaining(['FOLLOWUP_SCHEDULED', 'FOLLOWUP_COMPLETED', 'STAGE_CHANGE']));
  });

  it('requires a lost reason and cancels open tasks when a lead closes', async () => {
    const lead = await addLead(owner, p.id, { assigneeId: agent.userId });
    const task = await schedule(lead, 'CALL', inHours(5));
    await agent.c.post(`/leads/${lead}/stage`, { stage: 'LOST' }).expect(400);
    await agent.c.post(`/leads/${lead}/stage`, { stage: 'LOST', lostReason: 'Budget' }).expect(200);
    expect((await prisma.followUp.findUnique({ where: { id: task.id } })).status).toBe('CANCELLED');
    expect(await prisma.reminder.count({ where: { followUpId: task.id, status: 'PENDING' } })).toBe(0);
    await agent.c.post(`/leads/${lead}/follow-ups`, { type: 'CALL', dueAt: inHours(1) }).expect(409);
  });

  it('records contact attempts and moves the stage', async () => {
    const lead = await addLead(owner, p.id, { assigneeId: agent.userId });
    await agent.c.post(`/leads/${lead}/contact-attempts`, { channel: 'CALL', outcome: 'NO_ANSWER' }).expect(201);
    expect((await agent.c.get(`/leads/${lead}`)).body.stage).toBe('ATTEMPTED');
    await agent.c.post(`/leads/${lead}/contact-attempts`, { channel: 'CALL', outcome: 'CONNECTED' }).expect(201);
    const l = (await agent.c.get(`/leads/${lead}`)).body;
    expect(l.stage).toBe('CONTACTED');
    expect(l.firstResponseAt).toBeTruthy();
  });

  it('respects notification preferences and quiet hours, and is honest without a provider', async () => {
    await agent.c.put('/notifications/preferences', { email: { ASSIGNMENT: false }, quietStart: '', quietEnd: '' }).expect(200);
    const lead = await addLead(owner, p.id, { assigneeId: agent.userId });
    const n = await prisma.notification.findFirst({ where: { userId: agent.userId, leadId: lead } });
    expect(n.emailStatus).toBe('SKIPPED');
    await agent.c.put('/notifications/preferences', { email: { ASSIGNMENT: true } }).expect(200);
    const second = await addLead(owner, p.id, { assigneeId: agent.userId });
    while (await deliverPending(new Date(Date.now() + 1000)));
    const sent = await prisma.notification.findFirst({ where: { userId: agent.userId, leadId: second } });
    expect(sent.emailStatus).toBe('NOT_CONFIGURED');
    expect(sent.pushStatus).toBe('NOT_CONFIGURED');
    const night = new Date('2026-12-22T18:00:00Z'); // 23:30 IST
    expect(afterQuietHours(night, mergePrefs(), 'Asia/Kolkata').toISOString()).toBe('2026-12-23T02:30:00.000Z');
    const day = new Date('2026-12-22T06:00:00Z');
    expect(afterQuietHours(day, mergePrefs(), 'Asia/Kolkata')).toBe(day);
  });

  it('never shows one user another user’s notifications', async () => {
    const n = await prisma.notification.findFirst({ where: { userId: agent.userId, readAt: null } });
    await owner.c.post(`/notifications/${n.id}/read`, {}).expect(200);
    expect((await prisma.notification.findUnique({ where: { id: n.id } })).readAt).toBeNull();
  });

  it('tells the managers when the person a task belongs to has been removed', async () => {
    const lead = await addLead(owner, p.id, { assigneeId: agent.userId });
    const temp = await invite(owner, 'ADMIN');
    const task = (await owner.c.post(`/leads/${lead}/follow-ups`, { type: 'CALL', dueAt: inHours(2), assigneeId: temp.userId }).expect(201)).body;
    await owner.c.post(`/team/${temp.userId}/deactivate`, {}).expect(200);
    await processDueReminders(at(new Date(task.dueAt), 1));
    expect(await titles(manager.userId, lead)).toContain('Follow-up due now');
  });
});
