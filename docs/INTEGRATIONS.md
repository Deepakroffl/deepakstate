# Integrations

Nothing here is connected out of the box, and the app never shows a "connected" state.

## Inbound lead API
`POST {APP_URL}/api/v1/inbound/leads` with a JSON body (max 64 KB, 120 requests/minute per IP).

Create a key in **Settings → Lead intake API** (owner/admin). Each key feeds one project. The secret is shown once; the database holds only a salt and a SHA-256 hash.

Authenticate either way:
- **Signed (preferred):** `X-DS-Key: <keyId>`, `X-DS-Timestamp: <unix seconds>`, `X-DS-Signature: hex(HMAC-SHA256(secret, timestamp + "." + rawBody))`. Valid for 5 minutes.
- **Bearer (for tools that cannot sign):** `Authorization: Bearer <keyId>.<secret>`. Use only over HTTPS.

Fields: `name` (required), `phone` or `email` (one required), `location`, `source`, `external_id`, `received_at` (ISO 8601, or day/month/year in the workspace timezone), `landing_url`, `utm_source|medium|campaign|term|content`, `custom` (object). Other top-level keys are kept as custom fields.

Idempotency: send `Idempotency-Key`; otherwise `external_id`, otherwise a hash of the body, is used. A retry returns the first result. A new inquiry from an existing phone number in the same project is recorded as a new touchpoint on that lead.

## Google Sheets
Needs: edit access to the sheet, and DeepakState reachable from the internet over HTTPS (Google cannot reach `localhost`).
1. Create a key in DeepakState.
2. In the sheet: Extensions → Apps Script; paste `google-sheets.gs`.
3. Project Settings → Script Properties: `DS_ENDPOINT`, `DS_KEY_ID`, `DS_SECRET`, `SHEET_NAME`.
4. Run `sendNewRows` once and authorise it, then run `installTrigger` once.

Anyone who can edit the Apps Script project can read the secret, so limit who has that access.
The script has not been run against a live Google account; test it with one row first.

## Meta / Google lead forms
No native connector is built. Native ones need a Meta app with the `leads_retrieval` permission, a page access token and webhook verification, or a Google Ads lead-form webhook key. Until then, route leads through an automation tool (or a sheet) that calls the API above. Google Ads' webhook cannot set custom headers or send this body format, so it needs such a tool in between.

## Email (SMTP)
Set `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` and restart both processes. Configure SPF/DKIM for your sending domain.

## Browser push
Run `npx web-push generate-vapid-keys`, set the three `VAPID_*` variables, restart. Push needs HTTPS (or localhost). Each user opts in per browser under Settings.
