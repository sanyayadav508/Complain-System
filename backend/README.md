# Nagarik Bhopal — Backend

Express 4 + PostgreSQL 18 REST API with JWT authentication, role-based access
control, validation, rate limiting, structured logging, audit trails and image
uploads. It also keeps the original single-endpoint RPC API working so the
existing React frontend needs no changes to its data layer.

## Quick start

```bash
npm install
npm run db:setup     # creates every table and the first-run dataset
npm start            # http://localhost:5000
```

`npm start` also runs pending migrations and seeds an empty database, so
`db:setup` is only needed if you want to prepare the schema without starting
the server.

Open <http://localhost:5000> for the bundled frontend, or
<http://localhost:5000/api/health> to check readiness.

### Demo accounts

| Role     | Email                    | Password     |
| -------- | ------------------------ | ------------ |
| Resident | citizen@nagarik.bhopal   | Citizen@123  |
| Admin    | admin@nagarik.bhopal     | Admin@123    |
| Officer  | officer@nagarik.bhopal   | Officer@123  |

Extra seeded residents (`rahul@nagarik.bhopal`, `ankit@nagarik.bhopal`) also use
`Citizen@123`. The seeded sanitation officer is `SO-1042` in the South zone and
signs in at `/officer/login`.

### Complaint workflow

```
Reported (Pending) → Assigned → In-Progress → Resolved → Citizen Verification → Closed
                                                          └── No → Reopened
```

Every transition is written to both `complaint_timeline` (the public progress
timeline) and `status_history` (the internal audit trail with the actor and
role). Legacy `Pending`, `In-Progress`, `Resolved` and `Rejected` rows remain
valid.

## Environment

Copy `.env.example` to `.env`. The server reads:

| Variable | Default | Purpose |
| --- | --- | --- |
| `NODE_ENV` | `development` | Enables strict secret checks in production |
| `PORT` | `5000` | HTTP port |
| `DB_HOST` / `DB_PORT` | `localhost` / `5432` | PostgreSQL location |
| `DB_NAME` | `clean_bhopal_db` | Database name |
| `DB_USER` / `DB_PASSWORD` | `postgres` / empty | Database credentials |
| `DB_SSL` | `false` | Enable TLS to PostgreSQL |
| `DB_POOL_MAX` | `10` | Connection pool size |
| `JWT_SECRET` | demo fallback in dev | HS256 signing secret, 32+ chars required in production |
| `GOOGLE_CLIENT_ID` | empty (disabled) | OAuth 2.0 Web client ID used to verify Google ID tokens; no client secret needed |
| `AADHAAR_ENCRYPTION_KEY` | derived from `JWT_SECRET` in dev | AES-256-GCM key material for stored Aadhaar numbers (set in production) |
| `AADHAAR_LOOKUP_KEY` | derived from the encryption key | HMAC key for duplicate-Aadhaar lookup hashes (set in production) |
| `WHATSAPP_ENABLED` | `true` | Hard kill switch for non-OTP messages; the Admin → Settings toggle can disable them within this |
| `WHATSAPP_PROVIDER` | `meta` | `meta` for the Cloud API or `custom` for a compatible provider |
| `WHATSAPP_ACCESS_TOKEN` | empty (disabled) | Bearer token for the WhatsApp Business API |
| `WHATSAPP_PHONE_NUMBER_ID` | empty | Sender phone number ID used to build the Meta endpoint |
| `WHATSAPP_API_VERSION` | `v21.0` | Graph API version for the default endpoint |
| `WHATSAPP_API_URL` | empty | Full endpoint override for a compatible provider |
| `WHATSAPP_VERIFY_TOKEN` | empty | Shared token for the Meta webhook subscription handshake |
| `WHATSAPP_APP_SECRET` | empty | When set, webhook POSTs must carry a valid `x-hub-signature-256` |
| `PUBLIC_APP_URL` | empty | Base URL for signed `/#/track/<token>` links inside messages |
| `EXPOSE_WHATSAPP_OTP` | `true` outside production | Returns `devCode` when WhatsApp cannot send an OTP |
| `CORS_ORIGIN` | localhost dev ports | Comma-separated browser origins, or `*` |
| `BODY_LIMIT` | `4mb` | JSON body limit (complaint photos arrive as data URLs) |
| `UPLOAD_DIR` | `backend/storage/uploads` | Local image storage |
| `MAX_UPLOAD_BYTES` | `2000000` | Per-image upload limit |
| `RESET_TOKEN_TTL_MINUTES` | `30` | Password-reset token lifetime |
| `EXPOSE_RESET_TOKEN` | `true` outside production | Returns the reset token in the API response for development |
| `RATE_LIMIT_ENABLED` | `true` | Master switch for the limiter |
| `LOG_LEVEL` | `debug` / `info` | `error`, `warn`, `info`, `debug` |
| `TRUST_PROXY` | `false` | Set when running behind a reverse proxy |

## Commands

| Command | Description |
| --- | --- |
| `npm start` | Start the API (migrate + seed first) |
| `npm run server` | Start with file watching |
| `npm run db:setup` | Apply migrations and seed an empty database |
| `npm run db:import-wards` | Upsert the BMC ward master from `backend/db/data/bhopal-wards.json` |
| `npm run build` | Rebuild the frontend bundle |
| `npm run test:google` | Verify Google ID-token handling (signature, claims, key cache) |
| `npm test` | Run every backend test, including WhatsApp helpers and tracking tokens |

## Response format

Successful REST responses:

```json
{ "success": true, "data": { ... } }
```

Errors:

```json
{
  "success": false,
  "error": { "code": "VALIDATION", "message": "Password is required." },
  "requestId": "7d40b8a1-a025-4b0d-b481-8f758800aaa0"
}
```

List endpoints return `data.items` plus `total`, `page`, `pages` and `limit`.
Complaint lists also include `statusCounts`. Every response carries an
`X-Request-Id` header, and every request is logged as one JSON line.

Authentication uses `Authorization: Bearer <token>`. The RPC bridge additionally
accepts the token in the request body, matching the bundled frontend.

## REST endpoints

### Auth

| Method | Path | Access | Notes |
| --- | --- | --- | --- |
| GET | `/api/auth/google/config` | Public | `{ enabled, clientId }` for the browser's Google button |
| POST | `/api/auth/google` | Public | `credential` (Google ID token); creates or links a resident account and returns the normal JWT session |
| POST | `/api/auth/register` | Public | `name`, `phone` (required, 10 digits), `aadhaarNumber` (required, 12 digits), `password`, `phoneVerificationToken` (required while phone verification is enabled); `email` and `wardId` optional |
| POST | `/api/auth/phone/otp` | Public | `phone`, `purpose` (`registration` or `profile`); sends a 6-digit code on WhatsApp. `devCode` is returned only outside production when WhatsApp cannot deliver |
| POST | `/api/auth/phone/verify` | Public | `phone`, `code`, `purpose`; returns a short-lived purpose-bound `verificationToken` |
| POST | `/api/auth/login` | Public | `identifier` (email or 10-digit phone), `password`; residents only |
| POST | `/api/auth/admin/login` | Public | Same body; rejects non-admin accounts |
| POST | `/api/auth/officer/login` | Public | Same body; rejects non-officer accounts |
| GET | `/api/auth/me` | JWT | Returns the current account with masked Aadhaar status only |
| PATCH | `/api/auth/me` | JWT | Update `name`, `phone`, `wardId`; a changed phone needs a fresh `phoneVerificationToken` |
| POST | `/api/auth/aadhaar` | Resident JWT | `aadhaarNumber`; submits or retries Aadhaar verification |
| POST | `/api/auth/change-password` | JWT | `currentPassword`, `newPassword` |
| POST | `/api/auth/forgot-password` | Public | `identifier`; generic response, dev token when exposed |
| POST | `/api/auth/reset-password` | Public | `token`, `password`; revokes existing sessions |

### Complaints

| Method | Path | Access | Notes |
| --- | --- | --- | --- |
| GET | `/api/complaints` | JWT | `scope=mine`, `page`, `limit`, `status`, `assignedOfficerId`, `unassignedOfficer=true`, `verificationStatus`, `complaintCategory`, `complaintType`, `wasteType` (legacy), `wardId`, `priority`, `search`, `from`, `to`, `sort=newest\|oldest\|upvotes\|priority`. Officers always receive only their own assigned work. |
| POST | `/api/complaints` | JWT | `complaintCategory`, `complaintType` (or legacy `wasteType`), `description`, `address`, `priority?`, `wardId?`, `image?`, `position?` |
| GET | `/api/complaints/:id` | JWT | Full detail with comments, timeline, status history and assignments |
| POST | `/api/complaints/:id/upvote` | JWT | Toggles "me too" |
| POST | `/api/complaints/:id/comments` | JWT | `text` |
| POST | `/api/complaints/:id/verification` | Reporter or admin | `resolved` (`true`/`false`), `note?`; Yes → `Closed`, No → `Reopened` |
| PATCH | `/api/complaints/:id/status` | Admin | `status`, `note?`; `Resolved`/`Citizen Verification` starts the citizen check |
| PATCH | `/api/complaints/:id/assignment` | Admin | `wardId?`, `representativeId?`, `officerId?`, `note?`; reassigning closes the previous assignment |

### Sanitation officers

| Method | Path | Access | Notes |
| --- | --- | --- | --- |
| GET | `/api/officers` | Admin | Active officer directory for assignment |
| GET | `/api/officer/dashboard` | Officer | Total, pending, in progress, resolved, assigned today, recent work |
| GET | `/api/officer/profile` | Officer | The signed-in officer's profile |
| GET | `/api/officer/complaints` | Officer | Only complaints assigned to the signed-in officer |
| GET | `/api/officer/complaints/:id` | Officer | Assigned complaint detail with timeline and status history |
| PATCH | `/api/officer/complaints/:id/status` | Officer | `status`: `In-Progress` or `Resolved`, plus `note?`, `beforePhoto?`, `afterPhoto?`, `workNotes?` |
| PATCH | `/api/officer/complaints/:id/work` | Officer | Save `beforePhoto`, `afterPhoto`, `workNotes`, `note?` without changing status |
| POST | `/api/officer/complaints/:id/resolve` | Officer | Convenience route equivalent to `status: "Resolved"` |

Officers cannot delete complaints, edit the complaint category or citizen
details, verify their own work, or call any admin endpoint. Resolution is only
allowed for an assigned complaint and immediately asks the citizen
“Has your issue been resolved?”.

### Reference data

| Method | Path | Access |
| --- | --- | --- |
| GET | `/api/wards` | Public (needed by registration) |
| GET | `/api/wards/heatmap` | Public; ward-level total/pending/resolved counts for the map |
| POST / PUT / DELETE | `/api/wards` / `/api/wards/:id` | Admin |
| GET | `/api/representatives` | Public |
| POST / PUT / DELETE | `/api/representatives` / `/:id` | Admin |

`GET /api/wards` accepts `search`, `wardNumber`, `zoneNumber`,
`assemblyConstituency`, `assignedOfficerId` and `unassignedOfficer=true`.
Search covers ward number, name, area, zone, assembly constituency, councillor
name and councillor mobile. The admin RPC bridge adds `getWard`,
`assignWard` and `wardHeatmap`; `listWards` forwards the same filters.

### Dashboard, notifications, settings, search

| Method | Path | Access | Notes |
| --- | --- | --- | --- |
| GET | `/api/dashboard/me` | JWT | Resident totals, upvotes received, recent complaints |
| GET | `/api/dashboard/admin` | Admin | Totals, by status/category/waste/ward, 7-day trend, top complaints |
| GET | `/api/notifications` | JWT | Paginated inbox with unread count |
| PATCH | `/api/notifications/read` | JWT | Mark all read |
| PATCH | `/api/notifications/:id/read` | JWT | Mark one read |
| POST | `/api/notifications/broadcast` | Admin | `title`, `body`, `wardId?` |
| GET | `/api/settings` | Public | Support settings used by the public pages |
| PUT / PATCH | `/api/settings` | Admin | Full settings payload |
| GET | `/api/search?q=` | JWT | Complaints, wards, representatives; users for admins |
| GET | `/api/users?search&status&page&limit` | Admin | Residents only |
| PATCH | `/api/users/:id/status` | Admin | `status`: `active` or `blocked` |

### Uploads and health

| Method | Path | Access | Notes |
| --- | --- | --- | --- |
| POST | `/api/uploads` | JWT | `multipart/form-data`, field `file`; JPEG/PNG/WebP/GIF, max 2 MB |
| DELETE | `/api/uploads/:id` | Owner or admin | Removes the row and the stored file |
| GET | `/uploads/:filename` | Public | Stored image bytes |
| GET | `/api/health` | Public | 200 with database status, 503 when the database is down |

An uploaded image URL (`/uploads/...`) can be sent as the `image` field when
creating a complaint, alongside the existing data-URL support.

The built bundle in `assets/` is served with `Cache-Control: public, max-age=0`
and an ETag. A rebuilt bundle is therefore picked up on the next page load while
unchanged files still return `304 Not Modified`.

### WhatsApp and public tracking

| Method | Path | Access | Notes |
| --- | --- | --- | --- |
| GET | `/api/whatsapp/webhook` | Public | Meta subscription handshake; echoes `hub.challenge` when `hub.verify_token` matches `WHATSAPP_VERIFY_TOKEN` |
| POST | `/api/whatsapp/webhook` | Public | Delivery receipts; verified against `x-hub-signature-256` when `WHATSAPP_APP_SECRET` is set |
| GET | `/api/public/track/:token` | Public | Resolves a signed tracking token to a privacy-safe complaint view (no name, phone, email or address) |

## WhatsApp notifications

Every complaint transition writes a row to `whatsapp_outbox` and a background
worker (30-second interval, first pass after 8 seconds) delivers it. A provider
outage therefore never rolls back or blocks a complaint update.

- **Status messages:** submitted, assigned, work started, resolved, reopened and
  closed. Templates can include the complaint code, category, status, ward,
  officer, expected resolution and a signed `/#/track/<token>` link.
- **Admin alerts:** high-priority complaint, escalation and SLA overdue.
- **Officer alerts:** new assignment, priority change and escalation.
- **Recipients:** only verified numbers by default (`whatsappRequireVerifiedPhone`);
  invalid or unverified numbers are stored as `skipped` with a reason.
- **Dedupe:** one-off events use a fixed `dedupe_key`; repeatable events use a
  60-second bucket. A unique partial index makes duplicate queueing a no-op.
- **Retries:** 5 attempts with 1m, 5m, 15m, 1h and 6h backoff. 4xx responses fail
  fast except `408`/`429`; 5xx and network errors retry.
- **Credentials:** environment variables win over values saved from the admin
  screen. Saved credentials are encrypted with AES-256-GCM and never returned to
  the browser.

Templates support `{{code}}`, `{{citizenName}}`, `{{category}}`, `{{status}}`,
`{{officerName}}`, `{{expectedResolution}}`, `{{trackingLink}}`, `{{ward}}`,
`{{reason}}` and `{{escalationRole}}`. The default mode is plain text; set
`mode` to `template` to send approved Meta template names instead.

The admin screen exposes `whatsappSettings` (read), `saveWhatsAppSettings`,
`testWhatsApp` and `listWhatsAppOutbox`. In local `device` data mode messages are
still recorded in the outbox but cannot be delivered, and the test action reports
that the city API is required.

### Legacy RPC bridge

`POST /api/rpc` accepts `{ "method": "...", "args": { ... }, "token": "..." }`
and returns `{ "ok": true, "result": ... }` or
`{ "ok": false, "error": { "code": "...", "message": "..." } }`. It exposes the
same methods the frontend already calls (`login`, `listComplaints`,
`createComplaint`, `analytics`, `listWards`, ...) and delegates to the same
services as the REST routes, including their role checks.

Officer methods: `officerLogin`, `officerDashboard`, `officerProfile`,
`listOfficerComplaints`, `getOfficerComplaint`, `updateOfficerStatus`,
`resolveOfficerComplaint`, `updateOfficerWork`. Admin methods used by the
assignment screen: `listOfficers`, `assignComplaint`, `setComplaintPriority`.
The citizen verification step is `verifyComplaint`. Google methods:
`googleConfig` (public) and `googleLogin` (public; verified server-side).

Phone methods: `requestPhoneOtp` and `verifyPhoneOtp` (public, purpose-bound).
WhatsApp methods: `whatsappSettings`, `saveWhatsAppSettings`, `testWhatsApp` and
`listWhatsAppOutbox` (administrator only). Public tracking: `trackComplaint`.

Aadhaar methods: `submitAadhaar` (signed-in resident) and
`listCitizenVerifications`, `reviewCitizenVerification`,
`listVerificationAudit` (administrator only). See
[AADHAAR_VERIFICATION.md](../AADHAAR_VERIFICATION.md).

## Testing Google Sign-In

1. Set `GOOGLE_CLIENT_ID` in `.env` and restart the API.
2. Open `/login` or `/register` and use **Continue with Google** with a new
   Google account. A resident account is created and the dashboard opens.
3. Sign out, then sign in with the same Google account. It reuses the same row
   (no duplicate email account).
4. Sign in with an existing email/password resident, sign out, then use Google
   with the same email. The Google subject is linked and the password still
   works.
5. Try an administrator or officer email through Google. It is rejected with a
   message pointing to the staff sign-in page.
6. Automated verification tests: `npm run test:google` (signature, issuer,
   audience, expiry, unverified email, tampered token, key rotation and an
   unavailable JWKS endpoint).

## Testing the officer workflow

1. Run `npm start` (or `npm run db:setup && npm start`) so `003_officer_workflow`
   is applied and the demo officer exists.
2. Sign in as the administrator at `/admin/login`; open **Complaints**, choose a
   pending report, pick **Kavita Yadav** under *Sanitation officer* and save.
   The complaint moves to `Assigned` and the officer is notified.
3. Sign in at `/officer/login` with `officer@nagarik.bhopal` / `Officer@123`.
   The dashboard shows the assigned totals. Open **Assigned Complaints**, select
   the report, add work notes or before/after photos and press **Start work**.
4. Upload an after photo, note what was cleaned and press **Mark as resolved**.
   The complaint enters `Citizen Verification` and the citizen receives the
   “Has your issue been resolved?” notification.
5. Sign in as the resident at `/login`, open the complaint and answer **Yes** or
   **No**. Yes moves it to `Closed`; No moves it to `Reopened` and notifies the
   administrator and officer. The timeline and status history record every step
   with date and time.
6. Role checks: a resident or admin opening `/officer/dashboard` is redirected,
   and the officer cannot open any `/admin` route or call an admin RPC method.

## Testing WhatsApp notifications

1. Run `npm test` for the helper tests: number normalization, masking, template
   rendering, placeholder extraction, retry backoff, template overrides,
   privacy of complaint variables and signed tracking tokens.
2. With WhatsApp unconfigured, register a resident: **Send WhatsApp code**
   returns a demo code in development, and the outbox records the OTP as
   `skipped`/`queued` without blocking registration.
3. Configure the credentials, then use **Admin → Settings → WhatsApp
   notifications → Send test message** to check delivery.
4. Submit a complaint, assign an officer, start work, resolve and reopen it.
   Each transition appears in the outbox, duplicate events stay at one row and
   a failed provider response retries with the documented backoff.
5. Open the tracking link from a message: it shows status, ward, officer and the
   timeline, but never the citizen's name, phone, email or street address.
6. Try an invalid number and an unverified number: both are stored as `skipped`
   with a reason and the complaint workflow still succeeds.

## Database schema

Migrations live in `db/schema.sql` (plus `db/002_complaint_categories.sql`,
`db/003_officer_workflow.sql`, `db/004_advanced_features.sql`,
`db/005_aadhaar_verification.sql`, `db/006_ward_master_data.sql`,
`db/007_civic_operations.sql`, `db/008_notification_types.sql`,
`db/009_google_auth.sql` and `db/010_whatsapp_notifications.sql`) and are applied
by `db/migrate.js` under a PostgreSQL advisory lock. Tables:

| Table | Purpose | Key relationships |
| --- | --- | --- |
| `wards` | Ward master data and map centre | `representative_id → representatives.id` |
| `representatives` | Corporators and ward officers | `ward_id → wards.id` |
| `users` | Residents, officers and admins with PBKDF2 password hashes, encrypted Aadhaar identity fields, optional Google identity (`google_id`, `auth_provider`, `profile_photo`) and WhatsApp phone verification (`phone_verified`, `phone_verified_at`) | `ward_id → wards.id` |
| `officers` | Sanitation officer profile and work zone | `user_id → users.id` (unique) |
| `complaints` | Reports with category, issue type, status, priority, image, coordinates, assigned officer, before/after photos, work notes and verification state | `user_id → users.id`, `ward_id → wards.id`, `representative_id → representatives.id`, `assigned_officer_id → officers.id` |
| `complaint_upvotes` | One "me too" per user per complaint | Composite PK, cascades with complaint/user |
| `complaint_comments` | Discussion on a complaint | `complaint_id`, `user_id` |
| `complaint_timeline` | Public progress timeline | `complaint_id` |
| `complaint_assignments` | Officer assignment history (one active row per complaint) | `complaint_id`, `officer_id`, `assigned_by → users.id` |
| `status_history` | Every status transition with actor and role | `complaint_id`, `actor_id → users.id` |
| `notifications` | Per-user inbox | `user_id`, optional `complaint_id` |
| `app_settings` | Single JSONB settings row | — |
| `password_reset_tokens` | Hashed, single-use reset tokens | `user_id` |
| `phone_otps` | Hashed, single-use WhatsApp verification codes with purpose, expiry, attempt count and resend cooldown | `phone` digits, unique active row per purpose |
| `whatsapp_outbox` | Queued/delivered WhatsApp messages with template, payload, attempts, provider id, error and a unique `dedupe_key` | optional `complaint_id`, `user_id` |
| `whatsapp_credentials` | Encrypted provider credentials saved from the admin screen; environment variables take precedence | — |
| `uploads` | Image metadata | `user_id` |
| `audit_logs` | Auth and admin action trail | `actor_id` |

Foreign keys, CHECK constraints, uniqueness (email, phone digits, ward name)
and indexes on the common filters are defined in SQL. `updated_at` is maintained
by a trigger.

## Security notes

- Passwords are hashed with PBKDF2-SHA256 (120k iterations, per-user salt).
- Google ID tokens are verified server-side against Google's RS256 JWKS
  (issuer, audience, expiry, subject and verified email). Google-created
  accounts receive an unusable random password hash; no Google password or
  client secret is stored. Existing email accounts are linked by verified email
  and keep their password sign-in. Admin and officer accounts cannot use the
  resident Google flow.
- JWTs are HS256, pinned on verification, with role-specific lifetimes and a
  `tv` claim checked against `users.token_version`. Password resets revoke all
  existing sessions; a normal password change keeps the current one.
- Every authenticated request re-loads the account, so blocking a user takes
  effect immediately.
- Queries are parameterized; uploads check both MIME type and file signature.
- Aadhaar numbers are encrypted with AES-256-GCM before storage, duplicate
  checks use a keyed HMAC hash, and every API response carries only
  `XXXX XXXX 1234`. The lookup hash and ciphertext are never serialized.
- Resident complaint creation requires `verificationStatus = Verified`;
  administrators review requests and every decision is written to `audit_logs`.
- WhatsApp OTPs are stored as SHA-256 hashes, single-use, expire after 10
  minutes, allow 5 attempts and enforce a 30-second resend cooldown. A
  verification token is bound to one phone number and one purpose
  (`registration` or `profile`) and cannot be reused across them.
- WhatsApp credentials are read from environment variables first; credentials
  saved from the admin screen are encrypted with AES-256-GCM. The settings
  response returns only `configured`/`accessTokenSet` flags, never secret values.
- Tracking links are signed JWTs (`typ: complaint-track`) valid for 90 days and
  expose only a privacy-safe view of the complaint.
- Auth, upload and global rate limits are enabled by default.
- Audit rows record registrations, logins, password changes/resets, admin
  changes, broadcasts and uploads.
