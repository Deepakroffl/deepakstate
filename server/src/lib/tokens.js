import { prisma } from '../db.js';
import { randomToken, sha256 } from './crypto.js';
import { badRequest } from './errors.js';

/** Single-use, expiring link tokens. Only the hash is stored; a new token cancels older ones. */
export async function createToken(userId, purpose, ttl) {
  const value = randomToken();
  await prisma.userToken.updateMany({ where: { userId, purpose, usedAt: null }, data: { usedAt: new Date() } });
  await prisma.userToken.create({ data: { userId, purpose, tokenHash: sha256(value), expiresAt: new Date(Date.now() + ttl) } });
  return value;
}

export async function consumeToken(value, purpose) {
  const row = await prisma.userToken.findUnique({ where: { tokenHash: sha256(value) } });
  if (!row || row.purpose !== purpose) throw badRequest('This link is invalid or has expired.');
  const claimed = await prisma.userToken.updateMany({ where: { id: row.id, usedAt: null, expiresAt: { gt: new Date() } }, data: { usedAt: new Date() } });
  if (!claimed.count) throw badRequest('This link is invalid or has expired.');
  return row.userId;
}
