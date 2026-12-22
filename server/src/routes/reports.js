import { Router } from 'express';
import { DateTime } from 'luxon';
import { prisma } from '../db.js';
import { parse } from '../lib/errors.js';
import { toCsv } from '../lib/csv.js';
import { requireRole, LEADERS } from '../middleware/auth.js';
import { followUpScope } from '../services/access.js';
import { CLOSED_STAGES } from '../services/assignment.js';
import { audit } from '../services/audit.js';
import { leadWhere, listQuery, nameMap } from './leads.js';
import { viewWhere } from './followups.js';

const router = Router();
const EXPORT_LIMIT = 20000;
const pct = (n, d) => (d ? Math.round((n / d) * 1000) / 10 : null);

function tally(rows, key) {
  const out = new Map();
  for (const r of rows) {
    const k = key(r) ?? '(not recorded)';
    const e = out.get(k) ?? { label: k, leads: 0, contacted: 0, qualified: 0, visits: 0, won: 0 };
    e.leads += 1;
    if (r.contactedAt) e.contacted += 1;
    if (r.qualifiedAt) e.qualified += 1;
    if (r.visitScheduledAt) e.visits += 1;
    if (r.stage === 'WON') e.won += 1;
    out.set(k, e);
  }
  return [...out.values()].sort((a, b) => b.leads - a.leads);
}

router.get('/dashboard', async (req, res) => {
  const { ctx } = req;
  const zone = ctx.workspace.timezone;
  const now = new Date();
  const where = await leadWhere(ctx, {});
  const scope = await followUpScope(ctx);
  const open = { AND: [where, { stage: { notIn: CLOSED_STAGES } }] };
  const task = (view) => ({ AND: [scope, viewWhere(view, zone, now), { lead: { archivedAt: null } }] });
  const include = { lead: { select: { name: true, phone: true } } };
  const [total, newLeads, openCount, unassigned, overdueLeads, dueToday, overdueTasks, visits, actionTasks, fresh, projects, noNext] = await Promise.all([
    prisma.lead.count({ where }),
    prisma.lead.count({ where: { AND: [where, { stage: 'NEW' }] } }),
    prisma.lead.count({ where: open }),
    ctx.role === 'AGENT' ? 0 : prisma.lead.count({ where: { AND: [open, { assigneeId: null }] } }),
    prisma.lead.count({ where: { AND: [open, { nextFollowUpAt: { lt: now } }] } }),
    prisma.followUp.count({ where: task('today') }),
    prisma.followUp.count({ where: task('overdue') }),
    prisma.followUp.findMany({ where: { AND: [task('visits'), { dueAt: { gte: now } }] }, include, orderBy: { dueAt: 'asc' }, take: 8 }),
    prisma.followUp.findMany({ where: { AND: [scope, { status: 'SCHEDULED', dueAt: { lte: DateTime.fromJSDate(now, { zone }).endOf('day').toJSDate() }, lead: { archivedAt: null } }] }, include, orderBy: { dueAt: 'asc' }, take: 12 }),
    prisma.lead.findMany({ where: { AND: [open, { firstResponseAt: null, stage: 'NEW' }] }, orderBy: { createdAt: 'asc' }, take: 8, select: { id: true, name: true, createdAt: true, assigneeId: true, sourcePlatform: true } }),
    prisma.project.count({ where: { workspaceId: ctx.workspaceId } }),
    prisma.lead.count({ where: { AND: [open, { nextFollowUpAt: null, stage: { notIn: ['NEW', ...CLOSED_STAGES] } }] } }),
  ]);
  const names = await nameMap([...fresh.map((f) => f.assigneeId), ...actionTasks.map((t) => t.assigneeId), ...visits.map((v) => v.assigneeId)]);
  const named = (x) => ({ ...x, assigneeName: names[x.assigneeId] ?? null });
  const onboarding = ctx.role === 'OWNER' || ctx.role === 'ADMIN'
    ? {
      project: projects > 0,
      team: (await prisma.membership.count({ where: { workspaceId: ctx.workspaceId } })) > 1 || (await prisma.invitation.count({ where: { workspaceId: ctx.workspaceId } })) > 0,
      leads: total > 0,
    }
    : null;
  res.json({
    metrics: { total, newLeads, open: openCount, unassigned, overdueLeads, dueToday, overdueTasks, noNextStep: noNext },
    visits: visits.map(named), actionTasks: actionTasks.map(named), untouched: fresh.map(named), onboarding,
  });
});

const reportQuery = listQuery.pick({ projectId: true, from: true, to: true, source: true, campaign: true });

router.get('/summary', async (req, res) => {
  const { ctx } = req;
  const f = parse(reportQuery, req.query);
  const where = await leadWhere(ctx, f);
  const leads = await prisma.lead.findMany({
    where, take: 50000,
    select: { id: true, stage: true, sourcePlatform: true, utmCampaign: true, projectId: true, assigneeId: true, sourceReceivedAt: true, createdAt: true, firstResponseAt: true, contactedAt: true, qualifiedAt: true, visitScheduledAt: true, visitCompletedAt: true, nextFollowUpAt: true },
  });
  const projects = Object.fromEntries((await prisma.project.findMany({ where: { workspaceId: ctx.workspaceId }, select: { id: true, name: true } })).map((p) => [p.id, p.name]));
  const names = await nameMap(leads.map((l) => l.assigneeId));
  const now = Date.now();
  const sla = ctx.workspace.responseSlaMinutes;
  const responses = leads.filter((l) => l.firstResponseAt)
    .map((l) => Math.max(0, (l.firstResponseAt - l.createdAt) / 60000)).sort((a, b) => a - b);
  const slaEligible = leads.filter((l) => l.firstResponseAt || (!CLOSED_STAGES.includes(l.stage) && (now - l.createdAt) / 60000 > sla));
  const slaMet = slaEligible.filter((l) => l.firstResponseAt && (l.firstResponseAt - l.createdAt) / 60000 <= sla);
  const open = leads.filter((l) => !CLOSED_STAGES.includes(l.stage));
  const aging = [['0–2 days', 0, 3], ['3–7 days', 3, 8], ['8–14 days', 8, 15], ['15–30 days', 15, 31], ['Over 30 days', 31, Infinity]]
    .map(([label, min, max]) => ({ label, leads: open.filter((l) => { const d = (now - l.sourceReceivedAt) / 86400000; return d >= min && d < max; }).length }));
  const workload = new Map();
  for (const l of open) {
    const k = l.assigneeId ?? 'unassigned';
    const e = workload.get(k) ?? { label: k === 'unassigned' ? 'Unassigned' : names[k], open: 0, overdue: 0 };
    e.open += 1;
    if (l.nextFollowUpAt && l.nextFollowUpAt.getTime() < now) e.overdue += 1;
    workload.set(k, e);
  }
  const won = leads.filter((l) => l.stage === 'WON').length;
  const lost = leads.filter((l) => l.stage === 'LOST').length;
  const contacted = leads.filter((l) => l.contactedAt).length;
  const qualified = leads.filter((l) => l.qualifiedAt).length;
  const scheduled = leads.filter((l) => l.visitScheduledAt).length;
  const completed = leads.filter((l) => l.visitCompletedAt).length;
  res.json({
    totals: {
      leads: leads.length, contacted, qualified, scheduled, completed, won, lost,
      contactRate: pct(contacted, leads.length), qualificationRate: pct(qualified, leads.length),
      visitScheduledRate: pct(scheduled, leads.length), visitCompletedRate: pct(completed, scheduled),
      conversionRate: pct(won, leads.length), winRate: pct(won, won + lost),
      medianResponseMinutes: responses.length ? Math.round(responses[Math.floor((responses.length - 1) / 2)]) : null,
      slaMinutes: sla, slaRate: pct(slaMet.length, slaEligible.length), slaSample: slaEligible.length,
    },
    byProject: tally(leads, (l) => projects[l.projectId]),
    byStage: tally(leads, (l) => l.stage),
    bySource: tally(leads, (l) => l.sourcePlatform),
    byCampaign: tally(leads, (l) => l.utmCampaign).slice(0, 50),
    byDay: tally(leads, (l) => DateTime.fromJSDate(l.sourceReceivedAt, { zone: ctx.workspace.timezone }).toISODate()).sort((a, b) => a.label.localeCompare(b.label)).slice(-60),
    aging,
    workload: [...workload.values()].sort((a, b) => b.open - a.open),
    truncated: leads.length === 50000,
  });
});

router.get('/export.csv', requireRole(...LEADERS), async (req, res) => {
  const f = parse(listQuery, req.query);
  const where = await leadWhere(req.ctx, f);
  const rows = await prisma.lead.findMany({ where, include: { project: true }, orderBy: { createdAt: 'desc' }, take: EXPORT_LIMIT });
  const names = await nameMap(rows.map((r) => r.assigneeId));
  const zone = req.ctx.workspace.timezone;
  const when = (d) => (d ? DateTime.fromJSDate(d, { zone }).toFormat('yyyy-MM-dd HH:mm') : '');
  await audit(prisma, req.ctx.workspaceId, req.ctx.userId, 'leads.exported', 'lead', null, { count: rows.length });
  res.type('text/csv').attachment(`deepakstate-leads-${DateTime.now().setZone(zone).toISODate()}.csv`).send(`\uFEFF${toCsv(
    ['Name', 'Phone', 'Email', 'Location', 'Project', 'Stage', 'Priority', 'Assignee', 'Source', 'UTM source', 'UTM medium', 'UTM campaign', 'UTM term', 'UTM content', 'Landing page', 'Received', 'Added', 'Next follow-up', 'Lost reason'],
    rows.map((r) => [r.name, r.phone ?? r.phoneRaw, r.email, r.location, r.project.name, r.stage, r.priority, names[r.assigneeId], r.sourcePlatform, r.utmSource, r.utmMedium, r.utmCampaign, r.utmTerm, r.utmContent, r.landingUrl, when(r.sourceReceivedAt), when(r.createdAt), when(r.nextFollowUpAt), r.lostReason]),
  )}`);
});

export default router;
