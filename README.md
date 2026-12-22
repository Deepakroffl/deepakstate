# DeepakState

A real-estate lead CRM: capture leads, assign them, follow up on time, and see what needs action.
PostgreSQL, Express, React and Node, in JavaScript.

## Setup (development)

Needs Node 22+, and Docker or your own PostgreSQL 16.

```bash
docker compose up -d                 # PostgreSQL (with a test database) and Mailpit
cp .env.example .env                 # then set APP_SECRET
npm install
npm run db:generate -w server        # generate the Prisma client
npm run db:deploy                    # apply migrations
npm run db:seed                      # optional demo data (development only)
npm run dev                          # API :4000, worker, web http://localhost:5173
```

Generate a secret with `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`.

Without Docker, create the `deepakstate` and `deepakstate_test` databases yourself and set the two URLs in `.env`.

**Email in development:** with `SMTP_HOST` empty, nothing is sent. Read verification, invite and reset links with `npm run outbox`. To use Mailpit instead, set `SMTP_HOST=localhost`, `SMTP_PORT=1025` and open http://localhost:8025.

**Demo data:** sign in as `owner@demo.invalid`, `manager@demo.invalid`, `agent1@demo.invalid` or `agent2@demo.invalid`. The seed prints a random password, or uses `SEED_PASSWORD`. It refuses to run with `NODE_ENV=production`.

## Environment variables

| Variable | Required | Purpose |
|---|---|---|
| `DATABASE_URL` | yes | PostgreSQL connection |
| `APP_SECRET` | yes | 32+ random characters. Changing it invalidates CSRF tokens and all webhook secrets |
| `APP_URL` | yes in production | Exact public origin, used for origin checks and email links |
| `NODE_ENV` | production | Set to `production` when deployed |
| `PORT` | no | API port, default 4000 |
| `TRUST_PROXY` | behind a proxy | Number of reverse proxies, needed for correct rate limiting |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` | yes in production | Outgoing email |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | no | Browser push |
| `TEST_DATABASE_URL` | for tests | Name must end in `_test`; **wiped on every run** |

## Commands

| Command | What it does |
|---|---|
| `npm run dev` | API, worker and web with reload |
| `npm test` | API tests (real PostgreSQL) and UI component tests |
| `npm run lint` | ESLint |
| `npm run build` | Production web build into `client/dist` |
| `npm start` | API, also serving the built web app |
| `npm run worker` | Reminders, notifications and import processing |
| `npm run db:deploy` | Apply committed migrations (production) |
| `npm run db:migrate` | Create a new migration after a schema change (`prisma migrate dev`) |
| `npm run outbox` | Show development emails |

## Architecture

```
client/   React, Vite, Tailwind, React Router, TanStack Query
server/   Express REST API (/api/v1), Socket.IO, Prisma
  src/routes      HTTP layer and input validation (Zod)
  src/services    access rules, lead intake, assignment, follow-ups, reminders, delivery, imports
  src/worker.js   background process (pg-boss, in PostgreSQL)
  prisma/         schema, migrations, seed
docs/     integrations and the Google Sheets script
```

- **Two processes, one database.** Without the worker, reminders are not sent and imports stay queued.
- **Durable work.** Reminders, notifications and import rows are database records. The worker sweeps them every minute, so a restart does not lose them. `LISTEN/NOTIFY` makes imports and in-app alerts quicker.
- **Sessions** are server-side, in an HttpOnly cookie, with CSRF tokens and origin checks. No tokens in browser local storage.
- **Secrets:** passwords use Argon2id. Session and email tokens are stored as hashes. A webhook secret is derived from `APP_SECRET`; only a salt and hash are stored.

### Who sees what
| Role | Scope |
|---|---|
| Owner, Admin | Whole workspace |
| Manager | Projects they manage or belong to |
| Agent | Leads assigned to them |

The API enforces this on every request.

## Features

- Sign-up with email verification, password reset, invitations, roles, multiple workspaces
- Projects and members; automatic assignment to the eligible member with the fewest open leads in the project, with optional capacity
- Lead list with search, filters, bulk actions; timeline, notes, contact attempts, stages, attribution (first and later touches)
- CSV/XLSX import with column mapping, preview, duplicate handling and error report (5 MB, 5,000 rows)
- Follow-ups and site visits with reminders, overdue escalation, quiet hours, in-app, email and push notifications
- Dashboard, reports, CSV export, audit log, inbound lead API

## Behaviour to know

- Duplicates are matched by phone within a project, or by email when there is no phone.
- Workload and capacity are counted per project.
- Ad spend is not recorded, so there is no cost per lead, ROI or ROAS.
- Response and contact figures only reflect what the team logs.
- Changing a lead to "Visit scheduled" does not create reminders. Schedule a site-visit follow-up for those.
- Quiet hours (default 21:00 to 08:00) delay email and push, **including a 1-hour visit reminder**. Adjust them in Settings.
- Only owners and admins can import. Agents cannot create leads.

## Integrations needing credentials

See [docs/INTEGRATIONS.md](docs/INTEGRATIONS.md). SMTP, browser push, the Google Sheets script and any lead-ad source need your own accounts. No native Meta or Google Ads connector is built.

## Deployment

1. Provide managed PostgreSQL and set the production variables above.
2. `npm ci && npm run db:generate -w server && npm run build`
3. `npm run db:deploy`
4. Run `npm start` and `npm run worker` as two supervised processes.
5. Put them behind HTTPS with WebSocket support for `/socket.io`, and set `TRUST_PROXY`.

The first person to use the app signs up and creates the workspace. Sign-up is open to anyone who can reach the app, so restrict access at the proxy if that is not wanted.

- Run one API instance. Rate limits are held in memory and Socket.IO has no multi-node adapter.
- Keep `server` dev dependencies out of the runtime image if you build one; no Dockerfile is included.
- Back up PostgreSQL and test a restore.

## Personal data and retention

Lead names, phone numbers and emails are personal data. Nothing is sent to third-party analytics. There is **no automatic retention schedule**: owners and admins can delete a lead, but you should decide how long to keep leads, imports and audit entries, and check your obligations (for India, the DPDP Act) with a legal adviser. Exports leave the app's access control once downloaded.

## Known dependency advisories

At build time `npm audit --omit=dev` reported advisories with fixes only in new major versions:

- `cron-parser` via `pg-boss` 10 (moderate). The app passes only its own fixed schedules.
- `effect` and `deepmerge-ts` via the `prisma` CLI's config loader (high). Used by Prisma tooling, not by request handling.

Re-run the audit before deploying and plan the pg-boss and Prisma major upgrades.

## Not verified

These were not run while building: `docker compose up`, `npm run db:migrate`, real SMTP delivery, real browser push, the Google Sheets script against Google, and a deployment behind TLS.
