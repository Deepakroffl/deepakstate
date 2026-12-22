import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { rateLimit } from 'express-rate-limit';
import { config } from './config.js';
import { HttpError, logError } from './lib/errors.js';
import { loadSession, csrfProtection, requireAuth } from './middleware/auth.js';
import { authRouter } from './routes/auth.js';
import { inboundRouter } from './routes/inbound.js';
import team from './routes/team.js';
import projects from './routes/projects.js';
import leads from './routes/leads.js';
import followups from './routes/followups.js';
import imports from './routes/imports.js';
import notifications from './routes/notifications.js';
import reports from './routes/reports.js';
import settings from './routes/settings.js';

const clientDist = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'client', 'dist');

export function createApp({ rateLimits = {} } = {}) {
  const app = express();
  app.disable('x-powered-by');
  if (config.trustProxy) app.set('trust proxy', config.trustProxy);
  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        'default-src': ["'self'"], 'script-src': ["'self'"], 'style-src': ["'self'", "'unsafe-inline'"],
        'img-src': ["'self'", 'data:'], 'connect-src': ["'self'", config.appUrl.replace(/^http/, 'ws')],
        'frame-ancestors': ["'none'"], 'upgrade-insecure-requests': config.isProd ? [] : null,
      },
    },
    hsts: config.isProd,
  }));
  app.use('/api', cors({ origin: config.appUrl, credentials: true }));
  app.use('/api', (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });
  app.get('/api/v1/health', (req, res) => res.json({ ok: true }));

  // Machine-to-machine intake is authenticated by credential, not cookies, so it sits before CSRF.
  app.use('/api/v1/inbound', inboundRouter({ limit: rateLimits.inbound }));

  const api = express.Router();
  api.use(rateLimit({ windowMs: 60_000, limit: rateLimits.api ?? 600, standardHeaders: 'draft-7', legacyHeaders: false }));
  api.use(express.json({ limit: '200kb' }), cookieParser(), loadSession, csrfProtection);
  api.use('/auth', authRouter({ limit: rateLimits.auth }));
  api.use(requireAuth);
  api.use('/team', team);
  api.use('/projects', projects);
  api.use('/leads', leads);
  api.use('/follow-ups', followups);
  api.use('/imports', imports);
  api.use('/notifications', notifications);
  api.use('/reports', reports);
  api.use('/settings', settings);
  api.use((req, res, next) => next(new HttpError(404, 'NOT_FOUND', 'No such endpoint.')));
  app.use('/api/v1', api);

  if (existsSync(clientDist)) {
    app.use(express.static(clientDist, { index: false }));
    app.get(/^\/(?!api\/|socket\.io\/).*/, (req, res) => res.sendFile(path.join(clientDist, 'index.html')));
  }

  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err instanceof HttpError) return res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
    if (err.type === 'entity.too.large') return res.status(413).json({ error: { code: 'TOO_LARGE', message: 'The request is too large.' } });
    if (err.type === 'entity.parse.failed') return res.status(400).json({ error: { code: 'BAD_JSON', message: 'The request body is not valid JSON.' } });
    if (err.code === 'P2025') return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Record not found.' } });
    logError(`${req.method} ${req.baseUrl}${req.route?.path ?? ''}`, err);
    return res.status(500).json({ error: { code: 'SERVER_ERROR', message: 'Something went wrong. Please try again.' } });
  });
  return app;
}
