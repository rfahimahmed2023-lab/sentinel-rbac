# sentinel-rbac

The backend for a multi-company RBAC dashboard with a tamper-evident audit log. Built so far: the database
foundation (module 1), authentication (module 2), roles, members and invitations (module 3), and audit log search,
verification and export (module 4). PostgreSQL 18, Drizzle ORM, Hono and TypeScript.

## Run it

Needs Node 22.12 or later and Docker.

```sh
npm install
cp .env.example .env   # then set JWT_SECRET: openssl rand -base64 32
npm run db:up        # PostgreSQL 18 with the two roles
npm run db:migrate
npm test             # uses a scratch database, never your data
npm run dev          # API on http://localhost:3000, emails printed in the terminal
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
| `src/orgs/access.ts` | `outranks()`: the one rule for who may act on whom |
| `src/orgs/service.ts` | Companies, members, role changes, invitations |
| `src/http/company-routes.ts` | Every company route with the permission it needs |
| `src/http/app.ts` | Auth routes, middleware and the guard on company routes |
| `test/attacks.test.ts` | Replay, guessing, account discovery, cross-company and forged-token tests |
| `test/rbac.test.ts` | Permission matrix, escalation, last Owner, step-up, kill-switch and invitation tests |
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
| `GET /sessions`, `DELETE /sessions/{id}` | Access token | List and end own devices |
| `POST /password/forgot`, `POST /password/reset` | | Reset by email |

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
| `POST /audit-events/export` | yes | yes | yes | | |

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

`POST /audit-events/verify` recomputes the whole chain and returns one of:

```json
{ "valid": true, "verifiedCount": 128, "headHash": "..." }
{ "valid": false, "brokenAtSequence": 42, "reason": "content_changed", "expectedHash": "...", "actualHash": "..." }
```

| `reason` | Meaning |
| --- | --- |
| `content_changed` | The event was edited, even if the attacker recomputed its own hash |
| `event_missing` | The event was deleted. `actualHash` is null. `expectedHash` is null if the event after it is gone too |
| `unexpected_event` | An event is there that the chain never recorded |

To add a route, add a row to `src/http/company-routes.ts` and to the matrix in `test/rbac.test.ts`. A row without a
permission does not compile, and a row missing from the matrix fails the tests.

The dashboard keeps the access token in memory, never in `localStorage`, and sends one refresh at a time across
tabs (for example with the Web Locks API). Two at once look like a replay and end the session.

## Security design

**Company isolation has three layers.** `withContext()` sets the company for one transaction and row security
filters every company table by it; with nothing set, queries return no rows. References between company tables
include `organization_id`, so PostgreSQL rejects a cross-company link even from the table owner. The app connects
as `sentinel_app`, which owns nothing, and `connect()` refuses a role that would bypass row security.

*Limit:* this stops forgotten filters and wrong ids. It does not stop someone who can run arbitrary SQL as the
app, because they could set the company themselves. `users`, `sessions` and tokens are global by design, since
sign-in happens before a company is known. Reach other people's `users` rows only by joining `memberships`.

**The audit log is append-only and tamper-evident.** The app may only insert and read. A trigger assigns the
sequence, time, previous hash and SHA-256 hash, so callers cannot forge them. `verifyAuditChain()` detects
edited, removed and cut-off events and names the first one.

*Limit:* a database superuser or the owner role could rewrite a whole chain and its recorded head. Detecting that
needs the head hash copied somewhere they cannot write, which belongs to the audit module. Deleting old events
for retention also breaks the chain, so retention needs an archive step there.

*Cost:* events in one company are written one at a time. Record the event last in a transaction and keep
transactions short.

**Access tokens last 15 minutes and name one company.** Using one for another company returns 404, even if the user
belongs to both. Each request also checks that the session is live and the membership active, so logout, suspension
and reuse detection take effect at once instead of up to 15 minutes later. That costs a few indexed reads per request.

**Refresh tokens are stored only as SHA-256 hashes.** Each refresh token works once. If a used one comes back, someone
holds a copy, so the whole session is revoked and every company the user belongs to gets a critical audit event. A row lock lets only one of several simultaneous uses win; the
browser must therefore send one refresh at a time across tabs. A session ends after 1 idle hour or 24 hours in total.

**Passwords use Argon2id** with 64 MiB, 3 passes and 4 lanes, RFC 9106's second recommended setting. New passwords
need 15 characters, as NIST SP 800-63B-4 asks when there is no second factor.

*Limit:* NIST also asks for a check against known leaked passwords. That is not built yet.

**Guessing is slowed per account and per address.** The fifth failure in a row locks an email for 1 minute, doubling
up to 15. Fifty failures in 15 minutes block an address. An attempt is saved as failed before the password is
checked, so parallel guesses cannot slip through. A password reset works during a lock, so nobody can be kept out on
purpose. Blocked attempts are not logged one by one: the lock itself is, which stops an attacker flooding the log.

**Nobody can find out who has an account.** Unknown email, wrong password and disabled account give the same answer,
do the same hashing work and take at least 400 ms. Unknown emails lock too. Sign-up and reset always say "check your
email".

**Confirming an email needs the password too,** so nobody can sign up with your address, wait for you to click the
link and then share your account.

**Auth events go to the audit log of the active company.** Failures and threats to the account go to every company
the user belongs to. Events with no known user go to a separate chain that no company can read.

**Company routes are closed unless a row opens them.** One guard checks, in order, that the token is for this company
and the user is an active member (404), that a role grants the route's permission (403), and that dangerous routes have
a recent password check (403). Another company, an unknown id and a malformed id all give the same 404.

**You can only act on people who rank below you.** Owners outrank everyone. Anyone else must hold every permission the
other person holds, plus at least one more. The same rule covers the roles you hand out, so an Admin cannot create
another Admin or an Owner, change their own role, or combine custom roles into something as strong as Admin. Rights are
read again inside the change while the company is locked, so a demotion takes effect on requests already on their way.

**A company always keeps an active Owner.** The service refuses with `last_owner`, and a database trigger refuses at
commit as well, which covers races, bugs and manual SQL.

**Dangerous actions need the password again.** The step-up token lasts 5 minutes and only works with the session, user
and company it was made for. Wrong passwords count towards the sign-in lockout.

*Limit:* it can be used more than once in those 5 minutes, and it is only a password. A second factor would be stronger.

**Suspending or removing someone cuts them off at once.** Every session they have open in the company is revoked, and
open invitations they sent are cancelled so none is left as a way back in. Sessions in their other companies continue.

**People join only by accepting an invitation.** There is no way to add someone directly, because that would reveal who
has an account and skip their consent. A link works once, for 7 days, for the invited address only.

**Every change and every refused attempt is logged,** refusals as `access.denied` in the caller's own company. After
100 refusals in 15 minutes a user's further refused requests get 429 and are not logged, so nobody can bury real events.
Input that fails validation (400) is not logged.

**Audit queries cannot overload the database.** Pages hold at most 100 events and cost the same however deep they are.
Each query stops after 5 seconds and a chain check after 30. One person can read 120 pages a minute, run 20 checks in
10 minutes and 20 exports an hour, and a company runs one check at a time.

*Limit:* a check reads the whole chain. It took 3.3 seconds for 200,000 events on a small test machine, so at roughly
1.8 million events it would reach the 30 seconds and need to become a background job.

**Every check and export is in the audit log.** A broken chain writes a critical `audit.chain_broken` event. An export is
logged before any data leaves, so an aborted download is on record too. Reading pages is not logged.

**An export is complete or it fails.** Over 100,000 events it is refused, not cut short. `X-Event-Count` and the JSON
header say how many events to expect. Access is checked again for every 1,000 events, so removing someone also stops a
download that is running.

**CSV cells cannot run as formulas.** A cell starting with `=`, `+`, `-`, `@`, their full-width forms, a tab or a line
break, also after spaces, gets a leading apostrophe, and every cell is quoted. The JSON export keeps the exact values, so
use that one as evidence.

**Clean-up jobs are still needed** for `login_attempts` (personal data), expired `sessions` and `rate_limits`.
