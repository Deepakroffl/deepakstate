import { prisma } from '../db.js';
import { normalizePhone } from '../lib/phone.js';
import { resolveUtm, UTM_FIELDS } from '../lib/utm.js';
import { badRequest, conflict } from '../lib/errors.js';
import {
  lockProject, assertProjectAcceptsLeads, assertAssignable, setAssignee, autoAssign, notifyUnassigned, CLOSED_STAGES,
} from './assignment.js';
import { notify } from './notify.js';

export const STAGES = ['NEW', 'ATTEMPTED', 'CONTACTED', 'QUALIFIED', 'VISIT_SCHEDULED', 'VISIT_COMPLETED', 'NEGOTIATION', 'WON', 'LOST', 'NURTURE'];

const clean = (v, max = 500) => {
  const s = v === null || v === undefined ? '' : String(v).replace(/\0/g, '').trim();
  return s ? s.slice(0, max) : null;
};

/** Turns any intake source into the canonical lead shape. */
export function normalizeLeadInput(input) {
  const phoneRaw = clean(input.phone, 60);
  const landingUrl = clean(input.landingUrl, 2000);
  const explicit = Object.fromEntries(UTM_FIELDS.map((f) => [f, clean(input[f], 300)]));
  const utm = resolveUtm(explicit, landingUrl);
  const email = clean(input.email, 254)?.toLowerCase() ?? null;
  return {
    name: clean(input.name, 200),
    phone: normalizePhone(phoneRaw),
    phoneRaw,
    email: email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ? email : null,
    emailRaw: email,
    location: clean(input.location),
    sourcePlatform: clean(input.sourcePlatform, 100),
    ...utm,
    landingUrl,
    externalLeadId: clean(input.externalLeadId, 200),
  };
}

export function leadProblems(n) {
  const errors = [];
  const warnings = [];
  if (!n.name) errors.push('Name is missing.');
  if (!n.phone && !n.email) errors.push(n.phoneRaw ? 'Phone number is not valid and there is no valid email.' : 'A phone number or email is required.');
  else if (n.phoneRaw && !n.phone) warnings.push('Phone number is not valid; the original value is kept.');
  if (n.emailRaw && !n.email) warnings.push('Email address is not valid and was not stored.');
  return { errors, warnings };
}

/** Potential duplicate = same normalised phone in the same project (email when there is no phone). */
export function findDuplicate(db, projectId, n) {
  if (!n.phone && !n.email) return null;
  return db.lead.findFirst({
    where: { projectId, ...(n.phone ? { phone: n.phone } : { email: n.email }) },
    orderBy: { createdAt: 'asc' },
  });
}

const touchpointData = (n, occurredAt, payload) => ({
  sourcePlatform: n.sourcePlatform,
  ...Object.fromEntries(UTM_FIELDS.map((f) => [f, n[f]])),
  landingUrl: n.landingUrl,
  externalLeadId: n.externalLeadId,
  payload: payload ?? undefined,
  occurredAt,
});

async function applyRepeatInquiry(tx, existing, n, { actorId, via, occurredAt, customFields, payload }) {
  const changes = {};
  const data = {};
  for (const f of ['name', 'email', 'location']) {
    if (n[f] && n[f] !== existing[f]) {
      changes[f] = { from: existing[f], to: n[f] };
      data[f] = n[f];
    }
  }
  const mergedCustom = { ...existing.customFields };
  for (const [k, v] of Object.entries(customFields || {})) {
    if (mergedCustom[k] !== undefined && mergedCustom[k] !== v) changes[`custom:${k}`] = { from: mergedCustom[k], to: v };
    mergedCustom[k] = v;
  }
  // First-touch attribution on the lead is never overwritten; the new details become a touchpoint.
  const lead = await tx.lead.update({ where: { id: existing.id }, data: { ...data, customFields: mergedCustom, archivedAt: null } });
  await tx.touchpoint.create({ data: { leadId: lead.id, ...touchpointData(n, occurredAt, payload) } });
  await tx.activity.create({
    data: { leadId: lead.id, actorId, type: 'TOUCHPOINT', data: { via, source: n.sourcePlatform, campaign: n.utmCampaign, changes, unarchived: Boolean(existing.archivedAt) } },
  });
  return lead;
}

/**
 * Single intake path for manual entry, imports and inbound API.
 * onDuplicate: 'error' | 'skip' | 'update'. A duplicate is never silently created or merged.
 */
export async function intakeLead(tx, {
  workspaceId, projectId, data, actorId = null, via, onDuplicate = 'error', assigneeId, customFields = {}, rawPayload = null,
  receivedAt, dateRaw = null, priority = 'MEDIUM', notifyUser = true, assignmentReason,
}) {
  const project = await lockProject(tx, projectId);
  if (!project || project.workspaceId !== workspaceId) throw badRequest('Project not found.');
  assertProjectAcceptsLeads(project);
  const n = normalizeLeadInput(data);
  const { errors } = leadProblems(n);
  if (errors.length) throw badRequest(errors.join(' '));
  const occurredAt = receivedAt ?? new Date();

  const existing = await findDuplicate(tx, projectId, n);
  if (existing) {
    if (onDuplicate === 'skip') return { outcome: 'skipped', lead: existing };
    if (onDuplicate !== 'update') {
      throw conflict('DUPLICATE_LEAD', 'A lead with this phone number (or email) already exists in this project.', { leadId: existing.id });
    }
    const lead = await applyRepeatInquiry(tx, existing, n, { actorId, via, occurredAt, customFields, payload: rawPayload });
    if (lead.assigneeId && notifyUser && lead.assigneeId !== actorId) {
      await notify(tx, {
        workspaceId, userId: lead.assigneeId, category: 'ASSIGNMENT', title: 'Repeat inquiry from your lead',
        body: `${lead.name} enquired again${n.sourcePlatform ? ` via ${n.sourcePlatform}` : ''}.`, link: `/leads/${lead.id}`, leadId: lead.id,
        dedupeKey: `repeat:${lead.id}:${occurredAt.toISOString()}`,
      });
    }
    return { outcome: 'updated', lead };
  }

  const fields = { ...n };
  delete fields.emailRaw;
  let lead = await tx.lead.create({
    data: { workspaceId, projectId, ...fields, customFields, rawPayload: rawPayload ?? undefined, sourceReceivedAt: occurredAt, sourceDateRaw: dateRaw, priority },
  });
  await tx.touchpoint.create({ data: { leadId: lead.id, isFirst: true, ...touchpointData(n, occurredAt, rawPayload) } });
  await tx.activity.create({ data: { leadId: lead.id, actorId, type: 'CREATED', data: { via, source: n.sourcePlatform } } });

  if (assigneeId) {
    await assertAssignable(tx, lead, assigneeId);
    await setAssignee(tx, lead, assigneeId, { changedById: actorId, reason: assignmentReason ?? 'Manual assignment at creation', notifyUser });
  } else {
    const chosen = await autoAssign(tx, project, lead, { reason: assignmentReason ?? `Automatic (${via})`, notifyUser });
    if (!chosen && notifyUser) await notifyUnassigned(tx, project, lead);
  }
  lead = await tx.lead.findUnique({ where: { id: lead.id } });
  return { outcome: 'created', lead };
}

/** Recomputes the denormalised "next follow-up" and "next visit" columns. */
export async function refreshNext(tx, leadId) {
  const where = { leadId, status: 'SCHEDULED' };
  const next = await tx.followUp.findFirst({ where, orderBy: { dueAt: 'asc' } });
  const visit = await tx.followUp.findFirst({ where: { ...where, type: 'SITE_VISIT' }, orderBy: { dueAt: 'asc' } });
  await tx.lead.update({ where: { id: leadId }, data: { nextFollowUpAt: next?.dueAt ?? null, nextVisitAt: visit?.dueAt ?? null } });
}

export async function changeStage(tx, lead, stage, { actorId, lostReason = null }) {
  if (lead.stage === stage) return lead;
  if (stage === 'LOST' && !lostReason?.trim()) throw badRequest('A reason is required to mark a lead Lost.');
  const now = new Date();
  const rank = STAGES.indexOf(stage);
  const positive = stage !== 'LOST' && stage !== 'NURTURE';
  const data = {
    stage,
    lostReason: stage === 'LOST' ? lostReason.trim().slice(0, 500) : null,
    closedAt: CLOSED_STAGES.includes(stage) ? now : null,
  };
  if (positive && rank >= STAGES.indexOf('CONTACTED')) data.contactedAt = lead.contactedAt ?? now;
  if (positive && rank >= STAGES.indexOf('QUALIFIED')) data.qualifiedAt = lead.qualifiedAt ?? now;
  if (stage === 'VISIT_SCHEDULED') data.visitScheduledAt = lead.visitScheduledAt ?? now;
  if (stage === 'VISIT_COMPLETED') {
    data.visitScheduledAt = lead.visitScheduledAt ?? now;
    data.visitCompletedAt = lead.visitCompletedAt ?? now;
  }
  const updated = await tx.lead.update({ where: { id: lead.id }, data });
  await tx.activity.create({
    data: { leadId: lead.id, actorId, type: 'STAGE_CHANGE', data: { from: lead.stage, to: stage, lostReason: data.lostReason } },
  });
  if (CLOSED_STAGES.includes(stage)) await cancelOpenTasks(tx, lead.id, actorId, `Lead marked ${stage}`);
  return updated;
}

export async function cancelOpenTasks(tx, leadId, actorId, why) {
  const open = await tx.followUp.findMany({ where: { leadId, status: 'SCHEDULED' } });
  for (const f of open) {
    await tx.followUp.update({ where: { id: f.id }, data: { status: 'CANCELLED', outcome: why } });
    await tx.reminder.updateMany({ where: { followUpId: f.id, status: 'PENDING' }, data: { status: 'CANCELLED' } });
    await tx.activity.create({ data: { leadId, actorId, type: 'FOLLOWUP_CANCELLED', data: { followUpId: f.id, taskType: f.type, why } } });
  }
  await refreshNext(tx, leadId);
}

export const createLeadTx = (args) => prisma.$transaction((tx) => intakeLead(tx, args));
