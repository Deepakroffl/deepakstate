import express, { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { config } from '../config.js';
import { prisma } from '../db.js';
import { hmac, sha256, safeEqual } from '../lib/crypto.js';
import { HttpError, badRequest, parse } from '../lib/errors.js';
import { parseSheetDate } from '../lib/dates.js';
import { intakeLead, normalizeLeadInput, leadProblems } from '../services/leads.js';

/** Derived from the server secret and a per-credential salt, so the secret itself is never stored. */
export const webhookSecret = (id, salt) => `dsk_${hmac(config.appSecret, `webhook:${id}:${salt}`)}`;

const REPLAY_WINDOW = 300;
const denied = () => new HttpError(401, 'INVALID_CREDENTIALS', 'Invalid or missing webhook credentials.');

async function authenticate(req, raw) {
  const bearer = /^Bearer ([0-9a-f-]{36})\.(dsk_[0-9a-f]{64})$/.exec(req.get('authorization') ?? '');
  const keyId = bearer?.[1] ?? req.get('x-ds-key');
  if (!keyId || !/^[0-9a-f-]{36}$/.test(keyId)) throw denied();
  const credential = await prisma.apiCredential.findUnique({ where: { id: keyId } });
  if (!credential || credential.revokedAt) throw denied();
  if (bearer) {
    if (!safeEqual(sha256(bearer[2]), credential.secretHash)) throw denied();
    return credential;
  }
  const timestamp = req.get('x-ds-timestamp') ?? '';
  if (!/^\d{10}$/.test(timestamp) || Math.abs(Date.now() / 1000 - Number(timestamp)) > REPLAY_WINDOW) throw denied();
  const expected = hmac(webhookSecret(credential.id, credential.salt), `${timestamp}.${raw}`);
  if (!safeEqual(req.get('x-ds-signature') ?? '', expected)) throw denied();
  return credential;
}

const short = z.union([z.string(), z.number()]).transform(String).optional();
const schema = z.object({
  name: short, phone: short, email: short, location: short, source: short, external_id: short, received_at: short,
  landing_url: short, utm_source: short, utm_medium: short, utm_campaign: short, utm_term: short, utm_content: short,
  custom: z.record(z.string().max(100), z.union([z.string().max(2000), z.number(), z.boolean()])).optional(),
}).passthrough();

export function inboundRouter({ limit = 120 } = {}) {
  const router = Router();
  const limiter = rateLimit({ windowMs: 60_000, limit, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: { code: 'RATE_LIMITED', message: 'Too many requests.' } } });

  router.post('/leads', limiter, express.raw({ type: () => true, limit: '64kb' }), async (req, res) => {
    const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
    const credential = await authenticate(req, raw);
    let json;
    try {
      json = JSON.parse(raw);
    } catch {
      throw badRequest('The body must be JSON.');
    }
    const body = parse(schema, json);
    const workspace = await prisma.workspace.findUnique({ where: { id: credential.workspaceId } });
    const data = {
      name: body.name, phone: body.phone, email: body.email, location: body.location, sourcePlatform: body.source,
      externalLeadId: body.external_id, landingUrl: body.landing_url, utmSource: body.utm_source, utmMedium: body.utm_medium,
      utmCampaign: body.utm_campaign, utmTerm: body.utm_term, utmContent: body.utm_content,
    };
    const { errors } = leadProblems(normalizeLeadInput(data));
    if (errors.length) throw badRequest(errors.join(' '));
    let receivedAt;
    if (body.received_at) {
      receivedAt = parseSheetDate(body.received_at, workspace.timezone);
      if (!receivedAt) throw badRequest('received_at was not understood. Use ISO 8601 or day/month/year.');
    }
    const known = new Set(Object.keys(schema.shape));
    const customFields = { ...Object.fromEntries(Object.entries(json).filter(([k]) => !known.has(k)).slice(0, 50)), ...body.custom };
    const key = (req.get('idempotency-key') || (body.external_id ? `ext:${body.external_id}` : `body:${sha256(raw)}`)).slice(0, 200);

    const result = await prisma.$transaction(async (tx) => {
      // The unique insert makes concurrent retries wait for, then reuse, the first result.
      const claim = await tx.inboundRequest.createMany({ data: [{ credentialId: credential.id, idempotencyKey: key }], skipDuplicates: true });
      const where = { credentialId_idempotencyKey: { credentialId: credential.id, idempotencyKey: key } };
      if (!claim.count) return { replayed: true, ...(await tx.inboundRequest.findUnique({ where })).response };
      const r = await intakeLead(tx, {
        workspaceId: credential.workspaceId, projectId: credential.projectId, data, via: 'api', onDuplicate: 'update',
        customFields, rawPayload: json, receivedAt, dateRaw: body.received_at ?? null,
      });
      const response = { outcome: r.outcome, leadId: r.lead.id, assigned: Boolean(r.lead.assigneeId) };
      await tx.inboundRequest.update({ where, data: { leadId: r.lead.id, response } });
      await tx.apiCredential.update({ where: { id: credential.id }, data: { lastUsedAt: new Date() } });
      return response;
    });
    res.status(result.outcome === 'created' && !result.replayed ? 201 : 200).json(result);
  });
  return router;
}
