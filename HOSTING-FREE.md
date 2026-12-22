# Run DeepakState locally and host it free

Checked on 22 December 2026. Free-plan terms change, so re-check before relying on them.

## Which setup

| Part | Service | Free-plan catch |
|---|---|---|
| Database | Supabase | 500 MB; low-activity projects pause after 7 days; no backups |
| App (web + API + worker) | Render | Sleeps after 15 minutes idle; not meant for production |

Vercel cannot run this app's background worker, and its free Hobby plan is for non-commercial use only. Part D shows how to use it for the web screens if you still want it (needs Vercel Pro for a business).

Neon's free plan is not used here: the worker queries every minute, which would use up its monthly 100 compute-hours part way through the month.

**This free setup suits a demo or pilot.** Before putting real client leads in it, move to paid plans with backups.

## Part A: Run it on your computer

1. Install **Node.js 22 LTS** (nodejs.org) and **VS Code**. Check with `node -v`.
2. Right-click the zip, choose Extract All, and open the extracted folder in VS Code. Open Terminal > New Terminal. On Windows choose **Command Prompt** from the terminal's dropdown.
3. Create the local database: sign up at supabase.com, New project, name it `deepakstate-local`, pick the Mumbai or Singapore region, and save the database password. Use letters and numbers only in it.
4. In that project, **turn off the Data API** (Project Settings > Data API, or Integrations > Data API). The app does not use it, and leaving it on can expose lead tables.
5. Download the database certificate (Database > Settings > SSL Configuration > Download certificate). Save it in the project folder as `supabase-ca.crt`.
6. Click **Connect** at the top of the project and copy the **Session pooler** string (port 5432, host ending `pooler.supabase.com`). Not "Direct connection" and not port 6543.
7. Copy the settings file: `copy .env.example .env` (Mac: `cp .env.example .env`).
8. Make a secret:
   `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"`
9. Edit `.env`. Use the full path to the certificate, with forward slashes:

   ```
   APP_SECRET=paste-the-secret
   DATABASE_URL=postgresql://postgres.YOURREF:PASSWORD@YOUR-POOLER-HOST:5432/postgres?sslmode=verify-full&sslrootcert=C:/path/to/deepakstate/supabase-ca.crt
   DB_POOL_MAX=5
   RUN_WORKER_IN_API=false
   ```
10. Run these one at a time:

    ```
    npm install
    npm run db:generate -w server
    npm run db:deploy
    npm run dev
    ```
11. Open http://localhost:5173/signup and create your account. You are signed in at once.

To invite someone, open Team, create an invite link, copy it and send it to them.

Do not run `npm test` against Supabase. Tests wipe their database.

## Part B: Put the code on GitHub

1. Create an account at github.com and install **GitHub Desktop**.
2. File > Add local repository > choose the folder > "create a repository" > Create.
3. Before committing, check the file list: `.env` and `supabase-ca.crt` must **not** appear. (Both are ignored.)
4. Publish repository, with **Keep this code private** ticked.

## Part C: Host it

### C1. Live database
Create a second Supabase project, `deepakstate-live`, and repeat steps A4 to A6 for it. Keep it separate from the local one. Do not seed it.

### C2. Render
1. Sign up at render.com with GitHub. New > **Web Service** > pick your repository.
2. Settings:
   - Region: Singapore
   - Runtime: Node
   - Build command: `npm ci --include=dev && npm run db:generate -w server && npm run build`
   - Start command: `npm run db:deploy && npm start`
   - Instance type: Free
3. Under **Secret Files**, add a file named `supabase-ca.crt` and paste in the **live** certificate.
4. Environment variables (use a new secret, not the local one):

   | Key | Value |
   |---|---|
   | `NODE_VERSION` | `22` |
   | `NODE_ENV` | `production` |
   | `APP_URL` | `https://YOUR-SERVICE.onrender.com` |
   | `APP_SECRET` | new random secret |
   | `DATABASE_URL` | live session pooler string ending `?sslmode=verify-full&sslrootcert=/etc/secrets/supabase-ca.crt` |
   | `DB_POOL_MAX` | `5` |
   | `RUN_WORKER_IN_API` | `true` |
   | `TRUST_PROXY` | `1` |

5. Create the service. When the log shows "worker started inside the API process", open the URL.
6. If Render gave a different address from the one in `APP_URL`, correct `APP_URL` and redeploy. Sign-in fails if they differ.
7. **Sign up straight away.** The first person to sign up owns the app, and sign-up then closes.

**Locked out as owner?** On your computer, temporarily set `.env` to the live `DATABASE_URL`, live certificate and `APP_URL`, run `npm run reset-link -- you@example.com`, open the link, then restore `.env`.

### C3. Keep it awake
Reminders are not sent while the service sleeps. At cron-job.org, create a job that calls `https://YOUR-SERVICE.onrender.com/api/v1/health` every 10 minutes. Render's 750 free hours a month cover one service running all month.

## Part D (optional): Screens on Vercel, API on Render

Do Part C first. Then:

1. Add `vercel.json` in the project's top folder and push it:

   ```json
   {
     "rewrites": [
       { "source": "/api/:path*", "destination": "https://YOUR-SERVICE.onrender.com/api/:path*" },
       { "source": "/socket.io/(.*)", "destination": "https://YOUR-SERVICE.onrender.com/socket.io/$1" },
       { "source": "/(.*)", "destination": "/index.html" }
     ]
   }
   ```
2. In Vercel: Add New > Project > import the repository. Framework: Other. Build command: `npm run build`. Output directory: `client/dist`.
3. In Render, change `APP_URL` to the Vercel address, set `TRUST_PROXY` to `2`, and redeploy. From then on use only the Vercel address.

This part is untested. Live alerts may be slower because WebSockets may not pass through the rewrite, and the security headers the API sets on its own pages will not apply to Vercel's pages.

## If something fails

| Message | Fix |
|---|---|
| `self-signed certificate in certificate chain` | Wrong certificate or `sslrootcert` path |
| `ENETUNREACH` or timeout to the database | You used the Direct connection string; use Session pooler |
| `max clients reached` | Set `DB_POOL_MAX=5`; stop other copies using the same database |
| Sign-in or saving fails on the live site | `APP_URL` must match the browser address exactly |
| `vite: not found` on Render | Build command needs `--include=dev` |

After any change, push from GitHub Desktop; Render redeploys automatically.
