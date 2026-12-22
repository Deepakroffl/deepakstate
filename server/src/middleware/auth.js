import { config } from '../config.js';
import { prisma } from '../db.js';
import { hmac, randomToken, safeEqual, sha256 } from '../lib/crypto.js';
import { HttpError, forbidden } from '../lib/errors.js';

export const SESSION_COOKIE = 'ds_session';
export const CSRF_COOKIE = 'ds_csrf';
const SESSION_MS = 14 * 86400_000;
const IDLE_MS = 7 * 86400_000;

const cookieBase = () => ({ sameSite: 'lax', secure: config.isProd, path: '/' });

export function issueCsrf(res, sessionHash = 'anon') {
  const nonce = randomToken(18);
  const token = `${nonce}.${hmac(config.appSecret, `csrf:${nonce}:${sessionHash}`)}`;
  res.cookie(CSRF_COOKIE, token, { ...cookieBase(), httpOnly: false });
  return token;
}

/** Always creates a new session id, and drops the previous one (rotation). */
export async function startSession(req, res, userId, workspaceId) {
  if (req.sessionRecord) await prisma.session.deleteMany({ where: { id: req.sessionRecord.id } });
  const token = randomToken();
  const tokenHash = sha256(token);
  await prisma.session.create({ data: { tokenHash, userId, workspaceId, expiresAt: new Date(Date.now() + SESSION_MS) } });
  res.cookie(SESSION_COOKIE, token, { ...cookieBase(), httpOnly: true, maxAge: SESSION_MS });
  issueCsrf(res, tokenHash);
}

export async function endSession(req, res) {
  if (req.sessionRecord) await prisma.session.deleteMany({ where: { id: req.sessionRecord.id } });
  res.clearCookie(SESSION_COOKIE, cookieBase());
  issueCsrf(res);
}

/** Resolves a session token to a request context, or null. Role is re-read on every request. */
export async function resolveSession(token) {
  if (!token) return null;
  const session = await prisma.session.findUnique({ where: { tokenHash: sha256(token) }, include: { user: true } });
  if (!session) return null;
  const now = Date.now();
  if (session.expiresAt.getTime() < now || now - session.lastSeenAt.getTime() > IDLE_MS) return null;
  const membership = await prisma.membership.findUnique({
    where: { workspaceId_userId: { workspaceId: session.workspaceId, userId: session.userId } },
    include: { workspace: true },
  });
  if (!membership?.active) return null;
  if (now - session.lastSeenAt.getTime() > 300_000) {
    await prisma.session.updateMany({ where: { id: session.id }, data: { lastSeenAt: new Date() } });
  }
  return {
    session,
    ctx: { userId: session.userId, user: session.user, workspaceId: session.workspaceId, workspace: membership.workspace, role: membership.role, membership },
  };
}

export async function loadSession(req, res, next) {
  const found = await resolveSession(req.cookies?.[SESSION_COOKIE]);
  if (found) {
    req.sessionRecord = found.session;
    req.ctx = found.ctx;
  }
  next();
}

export function csrfProtection(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.get('origin');
  const header = req.get('x-csrf-token') || '';
  const cookie = req.cookies?.[CSRF_COOKIE] || '';
  const [nonce, mac] = header.split('.');
  const bound = req.sessionRecord?.tokenHash ?? 'anon';
  const ok = (!origin || origin === config.appUrl)
    && header && safeEqual(header, cookie)
    && nonce && mac && safeEqual(mac, hmac(config.appSecret, `csrf:${nonce}:${bound}`));
  if (!ok) return next(new HttpError(403, 'CSRF', 'Your security token expired. Refresh the page and try again.'));
  return next();
}

export function requireAuth(req, res, next) {
  if (!req.ctx) return next(new HttpError(401, 'UNAUTHENTICATED', 'Please sign in.'));
  return next();
}

export const requireRole = (...roles) => (req, res, next) => (roles.includes(req.ctx.role) ? next() : next(forbidden()));
export const ADMINS = ['OWNER', 'ADMIN'];
export const LEADERS = ['OWNER', 'ADMIN', 'MANAGER'];
