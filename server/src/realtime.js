import { Server } from 'socket.io';
import pg from 'pg';
import { parse as parseCookie } from 'cookie';
import { config } from './config.js';
import { prisma } from './db.js';
import { sha256 } from './lib/crypto.js';
import { logError } from './lib/errors.js';
import { SESSION_COOKIE, resolveSession } from './middleware/auth.js';

export async function attachRealtime(httpServer) {
  const io = new Server(httpServer, {
    cors: { origin: config.appUrl, credentials: true },
    allowRequest: (req, done) => done(null, !req.headers.origin || req.headers.origin === config.appUrl),
  });
  io.use(async (socket, next) => {
    const token = parseCookie(socket.handshake.headers.cookie ?? '')[SESSION_COOKIE];
    const found = await resolveSession(token);
    if (!found) return next(new Error('unauthenticated'));
    socket.data.tokenHash = sha256(token);
    socket.join(`${found.ctx.userId}:${found.ctx.workspaceId}`);
    return next();
  });

  let client;
  let closed = false;
  async function listen() {
    client = new pg.Client({ connectionString: config.databaseUrl });
    client.on('error', (e) => {
      logError('realtime listener', e);
      if (!closed) setTimeout(() => listen().catch((x) => logError('realtime reconnect', x)), 2000);
    });
    await client.connect();
    client.on('notification', async ({ payload }) => {
      try {
        const n = await prisma.notification.findUnique({ where: { id: payload } });
        if (!n) return;
        for (const socket of await io.in(`${n.userId}:${n.workspaceId}`).fetchSockets()) {
          // A logged-out or removed user must stop receiving, even on an open connection.
          const alive = await prisma.session.count({ where: { tokenHash: socket.data.tokenHash, expiresAt: { gt: new Date() } } });
          if (alive) socket.emit('notification', { id: n.id, title: n.title, body: n.body, link: n.link });
          else socket.disconnect(true);
        }
      } catch (e) {
        logError('realtime push', e);
      }
    });
    await client.query('LISTEN ds_notification');
  }
  await listen();
  return {
    io,
    close: async () => {
      closed = true;
      await client.end();
      await io.close();
    },
  };
}
