import { prisma } from '../db.js';

/** `meta` must hold ids and counts only, never phone numbers, emails, tokens or secrets. */
export function audit(db, workspaceId, actorId, action, targetType = null, targetId = null, meta = {}) {
  return (db ?? prisma).auditLog.create({ data: { workspaceId, actorId, action, targetType, targetId, meta } });
}
