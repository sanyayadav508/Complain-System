# Nagarik Bhopal — Civic Connect

A civic complaint platform for Bhopal: residents report waste and civic issues,
track their status, support each other's reports, administrators manage wards,
representatives, complaints and broadcasts, and sanitation officers work through
the complaints assigned to them.

The React + Vite frontend is unchanged. It now runs against a PostgreSQL-backed
Express API with JWT authentication and role-based access control.

## Run it

```bash
npm install
npm run db:setup
npm start
```

Then open <http://localhost:5000>.

| Role | Email | Password |
| --- | --- | --- |
| Resident | citizen@nagarik.bhopal | Citizen@123 |
| Administrator | admin@nagarik.bhopal | Admin@123 |
| Sanitation Officer | officer@nagarik.bhopal | Officer@123 |

Configuration lives in `.env` (see `.env.example`). PostgreSQL must be running.

## Frontend

The built bundle in `assets/` talks to the API automatically:

- served by Express on port 5000 → same-origin requests;
- opened with Live Server on port 5500/5501 → requests go to `http://localhost:5000`.

Rebuild after changing frontend code with `npm run build`. To restore the old
offline localStorage demo, build with `VITE_DATA_MODE=device`.

## Google Sign-In

Citizen login and registration include an official “Continue with Google”
button. Email/password sign-in remains available, and staff consoles are
unchanged.

1. Create an **OAuth 2.0 Web client** in Google Cloud Console.
2. Add your site origins (for example `http://localhost:5000` and
   `http://localhost:5500`) as **Authorized JavaScript origins**.
3. Set `GOOGLE_CLIENT_ID=...` in `.env` and restart the API.

The browser only forwards Google's ID token. The API verifies its RS256
signature, issuer, audience, expiry and verified email before creating a
resident account or linking an existing email account. No Google password or
client secret is stored. In offline `VITE_DATA_MODE=device` mode the button
explains that the city API is required.

Run `npm run test:google` for the token-verification unit tests.

## WhatsApp notifications

Residents verify their mobile number with a 6-digit WhatsApp code during
registration (and whenever the number changes in Settings). Verified numbers
receive automatic updates for submitted, assigned, work started, resolved,
reopened and closed complaints. Administrators can additionally alert the city
team and assigned officers about high-priority, escalated and overdue cases.

1. Create a WhatsApp Business app in Meta and copy the access token and phone
   number ID.
2. Set `WHATSAPP_ENABLED=true`, `WHATSAPP_ACCESS_TOKEN`,
   `WHATSAPP_PHONE_NUMBER_ID` and `WHATSAPP_VERIFY_TOKEN` in `.env`.
3. Point the Meta webhook to `https://your-host/api/whatsapp/webhook` and
   subscribe to `messages` delivery receipts. Set `WHATSAPP_APP_SECRET` to
   reject unsigned calls.
4. Set `PUBLIC_APP_URL` to the public site so tracking links
   (`/#/track/<signed token>`) work in the message.

Credentials can also be saved from **Admin → Settings → WhatsApp
notifications**; they are encrypted at rest and never returned to the browser.
The same screen edits templates, enables admin/officer alerts and sends a test
message. Every message is written to `whatsapp_outbox` first and delivered by a
30-second worker, so a provider outage never blocks a complaint update. Failed
sends retry with backoff (1m, 5m, 15m, 1h, 6h), duplicate events are suppressed
with a unique dedupe key, and unverified/invalid numbers are logged as
`skipped`. In local `VITE_DATA_MODE=device` mode messages are recorded in the
offline outbox but cannot be delivered.

Run `npm test` for the WhatsApp helper tests.

See [backend/README.md](backend/README.md) for the API reference, environment
variables and database schema, [ADVANCED_FEATURES.md](ADVANCED_FEATURES.md) for
the workflow, officer module, verification, analytics, i18n, reports and email
features (with test steps),
[AADHAAR_VERIFICATION.md](AADHAAR_VERIFICATION.md) for Aadhaar registration,
masking, admin approval, audit history and role rules, and
[WARD_MASTER_DATA.md](WARD_MASTER_DATA.md) for the BMC ward master schema,
import command, API changes, routing rules and data provenance.
