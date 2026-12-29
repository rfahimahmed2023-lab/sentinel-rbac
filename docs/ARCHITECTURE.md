# sentinel-rbac

The backend for a multi-company RBAC dashboard with a tamper-evident audit log. Built so far: the database
foundation (module 1), authentication (module 2), roles, members and invitations (module 3), audit log search,
verification and export (module 4), hardening with an external audit anchor (module 5), and the control plane of
Heimdall v2: departments, a policy proxy, the HR kill-switch, the daily workspace, just-in-time access and incidents. PostgreSQL 18, Drizzle ORM, Hono and TypeScript.

The browser app, Heimdall (module 6), is in [`web/`](web/README.md) with its own packages and tests.

## Run it

Needs Node 22.12 or later and Docker.

```sh
npm install
cp .env.example .env   # then set JWT_SECRET and ANCHOR_SECRET, each from: openssl rand -base64 32
npm run db:up        # PostgreSQL 18 with the two roles
npm run db:migrate
npm test             # uses a scratch database, never your data
npm run dev          # API on http://localhost:3000, emails printed in the terminal
```

`npm run demo:seed` adds an example company, Bifrost Freight, for the "Explore Live Demo" button. Its password is public,
so it refuses to run in production or on a database that is not local, unless `ALLOW_PUBLIC_DEMO=true` says that this is
intended. On a public server its accounts can look at everything and change nothing ([details](docs/deploy.md#7-optional-the-public-live-demo)). After an update, run `npm run db:migrate` again.

Then, in a second terminal, the app on http://localhost:5173:

```sh
cd web
npm install
npm run dev
```

## Layout

| Path | Contents |
| --- | --- |
| `src/db/schema/` | Tables, indexes and row security policies: `identity`, `tenancy`, `audit` |
| `drizzle/0000_context.sql` | The functions that hold the current company and user |
| `drizzle/0001_schema.sql` | Generated from the TypeScript schema |
| `drizzle/0002_security.sql` | Grants, audit hash chain, system role seeding, permission list |
| `src/db/client.ts` | `connect()` and `withContext()`: the only way to reach company data |
| `src/db/audit.ts` | `recordAuditEvent()` and `verifyAuditChain()` |
| `drizzle/0003_auth.sql`, `0004_auth_security.sql` | Active company per session, audit severity, rate limits |
| `src/auth/service.ts` | Every auth operation and the audit event it writes |
| `src/auth/sessions.ts` | Session start, refresh token rotation, revocation |
| `src/auth/throttle.ts` | Progressive lockout and rate limits |
| `src/auth/trail.ts` | Writes events and refused attempts to the right audit chain |
| `drizzle/0005_last_owner.sql` | Database backstop: a company always keeps an active Owner |
| `drizzle/0007_audit_verifier.sql` | The hash chain check |
| `src/audit/service.ts` | Audit log search, verification and export, with their limits |
| `src/audit/export.ts` | JSON and CSV files, and the protection against spreadsheet formulas |
| `src/anchor/` | External copies of the audit head: signing, the check, and the file, S3 and webhook stores |
| `drizzle/0008_hardening.sql` | Functions for the anchor and clean-up jobs |
| `drizzle/0009_avatars.sql` | Profile photos |
| `drizzle/0011_ecosystem_v2.sql`, `src/db/schema/ecosystem.ts` | v2: departments, workspace tiers, the eight workforce and control plane tables |
| `src/control-plane/pdp.ts` | The policy decision point: every v2 rule, as a pure function |
| `src/control-plane/pep-proxy.ts` | The policy enforcement point in front of `/api/v2`, the decision ledger and the incidents |
| `src/control-plane/offboard.ts`, `routes.ts` | The HR kill-switch, and the v2 route table |
| `drizzle/0012_ems_soc.sql` | v2: expired grants, the posture numbers, incident notes, Auditors in the SOC |
| `src/control-plane/identity.ts`, `drizzle/0013_corporate_identity.sql`, `0014_leadership_identity.sql` | v2: names and photos, governed by HR and Leadership in each company, and Leadership's by Leadership alone |
| `src/ems/routes.ts` | v2: people, desk, work items, approvals, department records, policy exceptions |
| `src/control-plane/jit.ts`, `incidents.ts` | Just-in-time access, and the incident command center |
| `src/control-plane/breach-demo.ts` | The public sandbox: no account, no writes |
| `docs/V2_API_CONTRACT.md` | Every v2 endpoint with its shapes, and the demo personas |
| `src/seed-demo.ts`, `src/demo-access.ts` | The example company, where it may go, and who counts as a demo account |
| `src/auth/leaked-passwords.ts` | The Have I Been Pwned lookup |
| `src/mail.ts`, `src/mail/` | Email interface with console, SMTP and Resend transports |
| `src/mail/template.ts` | The words and the HTML layout of the emails with a link |
| `src/jobs.ts`, `src/run-job.ts` | Scheduled anchoring and clean-up, in the server or from cron |
| `src/config.ts`, `src/wiring.ts` | Checks the settings, then picks the outside services they name |
| `src/orgs/access.ts` | `outranks()`: the one rule for who may act on whom |
| `src/orgs/service.ts` | Companies, members, role changes, invitations |
| `src/http/company-routes.ts` | Every company route with the permission it needs |
| `src/http/app.ts` | Auth routes, middleware and the guard on company routes |
| `test/attacks.test.ts` | Replay, guessing, account discovery, cross-company and forged-token tests |
| `test/rbac.test.ts` | Permission matrix, escalation, last Owner, step-up, kill-switch and invitation tests |
| `test/anchor.test.ts`, `test/hardening.test.ts` | Database rewrite, anchor stores, leaked passwords, headers, CORS, CSRF, clean-up, email |
| `test/control-plane-v2.test.ts` | v2: decision matrix, both layers between departments, kill-switch, self-approval, ledger |
| `test/ecosystem-v2.test.ts` | v2: just-in-time access, approvals, exceptions, incidents, the sandbox, placements, the demo seed |
| `test/identity.test.ts` | Names and photos: who may change them, refusals and incidents, the log, other companies, the demo |
| `test/avatar.test.ts` | Hostile, oversized and foreign pictures, limits and audit events |
| `test/audit.test.ts`, `test/audit-api.test.ts` | Tampering, audit access, search, export and CSV formula tests |

To change the schema, edit `src/db/schema/`, run `npx drizzle-kit generate --name what_changed`, review the
SQL and commit it. For grants, triggers or functions use `npx drizzle-kit generate --custom --name what_changed`.
Never edit a migration that has been applied. New tables need their own grants, and every table with
`organization_id` needs row security: a test fails if it is missing.

## Auth API

All under `/v1/auth`. Every request except `GET` must carry the dashboard's `Origin` header, which browsers add.

| Method and path | Needs | Result |
| --- | --- | --- |
| `POST /register` | | Emails a confirmation link |
| `POST /verify-email` | Link token and password | Confirms the address and signs in |
| `POST /login` | | Access token in the body, refresh token in an HttpOnly cookie |
| `POST /refresh` | Cookie | New access token and cookie |
| `POST /logout` | Cookie | Ends the session |
| `POST /switch-organization` | Access token | Access token for another of the user's companies |
| `GET /me` | Access token | User, companies and active company |
| `PATCH /me/avatar`, `DELETE /me/avatar` | Access token | Sets or removes the own profile photo. For HR's Department Admin and Leadership only: the v2 policy decides, and everyone else is refused |
| `GET /sessions`, `DELETE /sessions/{id}` | Access token | List and end own devices |
| `POST /password/forgot`, `POST /password/reset` | | Reset by email |
| `POST /password/change` | Access token and current password | Changes it and signs out other devices |
| `POST /step-up` | Access token and password | Step-up token, valid for 5 minutes |
| `POST /invitations/accept` | Access token and link token | Joins the company with an existing account |
| `POST /invitations/register` | Link token | Creates an account and joins. Then sign in |

`POST /v1/orgs` creates another company for a signed-in user, who becomes its Owner.

## Company API

All under `/v1/orgs/{orgId}`. "Password" means the request also needs a step-up token in `X-Step-Up-Token`.

| Method and path | Owner | Admin | Auditor | Member | Password |
| --- | --- | --- | --- | --- | --- |
| `GET /` | yes | yes | yes | yes | |
| `PATCH /` (rename) | yes | | | | |
| `POST /transfer-ownership` | yes | | | | yes |
| `GET /me/permissions` | yes | yes | yes | yes | |
| `GET /members?limit=&after=&search=` | yes | yes | yes | yes | |
| `PUT /members/{id}/roles` | yes | yes | | | yes |
| `PATCH /members/{id}` (suspend, reactivate) | yes | yes | | | yes |
| `DELETE /members/{id}` | yes | yes | | | yes |
| `GET /roles` | yes | yes | yes | | |
| `GET /invitations` | yes | yes | | | |
| `POST /invitations` | yes | yes | | | yes |
| `DELETE /invitations/{id}` | yes | yes | | | |
| `GET /audit-events` | yes | yes | yes | | |
| `POST /audit-events/verify` | yes | yes | yes | | |
| `POST /audit-events/anchor` | yes | yes | yes | | |
| `POST /audit-events/export` | yes | yes | yes | | yes |

An Admin can only act on people, and hand out roles, that rank below Admin. `{id}` is the membership id from
`GET /members`, not the user id.

### Audit log

`GET /audit-events` returns `{ events, next }`, newest first. Send `next` back as `cursor` for the following page.

| Parameter | Meaning |
| --- | --- |
| `action` | One full action name, such as `members.removed` |
| `actorId` | The user id of the person who acted |
| `severity` | `info`, `warning` or `critical` |
| `from`, `to` | Times with a zone, such as `2026-12-01T00:00:00Z`. `from` is included, `to` is not |
| `limit` | 1 to 100, normally 50 |

`POST /audit-events/export` takes the same filters in a JSON body, plus `"format": "json"` or `"csv"`.

`POST /audit-events/verify` recomputes the whole chain, compares it with the external anchor and returns one of:

```json
{ "valid": true, "verifiedCount": 128, "headHash": "...", "anchor": { "status": "matched", "sequence": 120, "anchoredAt": "..." } }
{ "valid": false, "brokenAtSequence": 42, "reason": "content_changed", "expectedHash": "...", "actualHash": "...", "anchor": { ... } }
```

| `reason` | Meaning |
| --- | --- |
| `content_changed` | The event was edited, even if the attacker recomputed its own hash |
| `event_missing` | The event was deleted. `actualHash` is null. `expectedHash` is null if the event after it is gone too |
| `unexpected_event` | An event is there that the chain never recorded |
| `anchor_mismatch` | The chain looks fine but is not the one that was anchored. The change is at `brokenAtSequence` or earlier |
| `anchor_untrusted` | The anchor store was tampered with. `brokenAtSequence` is null |

| `anchor.status` | Meaning |
| --- | --- |
| `matched` | Everything up to `sequence` is what was anchored. Only this rules out a rewritten database |
| `none`, `unavailable` | Not anchored yet, or the store cannot be reached. `valid` then covers the chain alone, so show this to the user |
| `mismatch`, `untrusted` | See the reasons above |

`POST /audit-events/anchor` anchors the newest event now and returns `{ sequence, headHash, anchoredAt }`.

## Control plane API (v2)

All under `/api/v2`, for the company named in the access token. Access depends on the membership's `department` and
`workspace_tier` (`member`, `admin`, `dept_admin`, `leadership`), not on the v1 role.

Every endpoint, who may use it and what it returns is in [`docs/V2_API_CONTRACT.md`](docs/V2_API_CONTRACT.md).

*Owners are `leadership` in `executive`,* from the moment they become one, and those of existing companies since the v2
migration. Everyone else starts as `member` of `engineering`, until HR's admin or Leadership places them.

An Owner who hands over the company leaves Leadership with it: they become a `member`, of `engineering` if they were in
`executive`. An Owner whose role is changed in any other way stays in Leadership until someone places them elsewhere.

## Going to production

[`docs/deploy.md`](docs/deploy.md) is the checklist, step by step. `npm run build` compiles `src/` into `dist/`, `npm start` runs
it, and the `Dockerfile` does both in a small image that runs as a non-root user. `npm start` takes its settings from the
environment and does not read `.env`.

With `NODE_ENV=production` the server refuses to start with development settings.

| Setting | Development | Production |
| --- | --- | --- |
| `APP_ORIGIN` | `http://localhost:5173` | Must be `https` |
| `ANCHOR_STORE` | `file` | `s3` or `webhook` |
| `MAIL_TRANSPORT` | `console` | `smtp` or `resend` |

- Keep `ANCHOR_SECRET` away from everyone who can change the database, and never change it.
- For `s3`, create a bucket with versioning and Object Lock, ideally in another AWS account. The permissions the app needs
  are listed in `src/anchor/s3-store.ts`. Test it once with your real bucket: the automated tests check that the lock is
  requested, not that AWS enforces it.
- For `webhook`, `src/anchor/webhook-store.ts` describes the two calls your service must answer.
- The server anchors every 15 minutes and cleans up daily. With several servers, one of them does each run. To use cron as
  well: `npm run job anchor`, `npm run job clean-up` and `npm run job expire-jit`. The anchor job exits with 1 if anything is wrong, so alert on that
  and on `ALERT` in the server log. Someone who rewrote the database could also delete the audit event about it.
- Point the load balancer at `GET /health`. It answers `{"status":"ok"}`, or 503 with `{"status":"unavailable"}`.

To add a route, add a row to `src/http/company-routes.ts` and to the matrix in `test/rbac.test.ts`. A row without a
permission does not compile, and a row missing from the matrix fails the tests.

The dashboard keeps the access token in memory, never in `localStorage`, and sends one refresh at a time across
tabs (for example with the Web Locks API). Two at once look like a replay and end the session.

## Security design

Moved to [`docs/SECURITY_DESIGN.md`](./SECURITY_DESIGN.md) for direct access.
