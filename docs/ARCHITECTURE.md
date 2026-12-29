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

**Emails cannot be used to inject a page.** Everything that varies in the HTML is escaped, and the emails load nothing, so
opening one tells nobody. The confirmation email leaves out the name that was typed, because anyone can sign up with a
stranger's address. The one-time token is always after `#`, so it does not reach a server log.

**Company isolation has three layers.** `withContext()` sets the company for one transaction and row security
filters every company table by it; with nothing set, queries return no rows. References between company tables
include `organization_id`, so PostgreSQL rejects a cross-company link even from the table owner. The app connects
as `sentinel_app`, which owns nothing, and `connect()` refuses a role that would bypass row security.

*Limit:* this stops forgotten filters and wrong ids. It does not stop someone who can run arbitrary SQL as the
app, because they could set the company themselves. `users`, `sessions` and tokens are global by design, since
sign-in happens before a company is known. Reach other people's `users` rows only by joining `memberships`.

**Departments are separated twice.** The proxy in front of `/api/v2` reads the live membership, asks the decision point, and
writes the answer with its latency to `policy_decisions` before a handler runs. Row security then limits the handler's
transaction to the same department, so a mistake in one layer is caught by the other. Both ask one database function
whether a just-in-time grant is open. A path outside the route table is 404, even if someone mounts a handler for it. A
refusal is also in the hash chain, and one across departments, with a dead token or on one's own request opens a security
incident that carries the chain's hash. The limit of 100 recorded refusals in 15 minutes applies here too.

**A just-in-time grant stops by the clock.** Row security and the proxy ask the database for open grants at every request, so
approving, revoking and running out need no job and no new token. A sweep every five minutes only marks what ran out and
logs it. A grant reads and never writes, lasts at most 48 hours, and nobody decides their own.

**Nobody clears their own name.** An incident can be worked on by Leadership, IT's admin and Auditors, but never by the person whose
request opened it. A company whose only responder is its Owner should give someone the Auditor role.

**The log says that something happened in a silo, not what.** Auditors of the console read the whole audit log, so events
about records, work and approvals name the department and the changed fields, never titles, amounts or contents.

**The public breach sandbox cannot be turned against anyone.** It takes only the name of a scenario, makes up its attackers,
and writes nothing, not even its own rate limit, which is kept in memory (20 a minute for an address, 600 in all).

*Limit:* policy exceptions are recorded and approved by two people, but the decision point does not act on them yet.

**Offboarding ends a person's access in one transaction.** Access tokens carry the membership's `token_version`, and every
request compares it with the database, so tokens that were already issued stop at once, also those of a session that has
moved to another company. Sessions, refresh tokens, open invitations, desk sessions and just-in-time grants end with it.
HR cannot offboard Leadership or an Owner, nobody can offboard themselves, and the v1 console cannot reactivate the
person: remove them and send a new invitation.

*Limit:* a request whose transaction began before the offboarding committed may still finish. The offboarding does not wait
for it, because then a person could hold off their own by keeping requests running.

**The audit log is append-only and tamper-evident.** The app may only insert and read. A trigger assigns the
sequence, time, previous hash and SHA-256 hash, so callers cannot forge them. `verifyAuditChain()` detects
edited, removed and cut-off events and names the first one.

Deleting old events for retention would break the chain, so retention needs an archive step that is not built yet.

*Cost:* events in one company are written one at a time. Record the event last in a transaction and keep
transactions short.

**Access tokens last 15 minutes and name one company.** Using one for another company returns 404, even if the user
belongs to both. Each request also checks that the session is live and the membership active, so logout, suspension
and reuse detection take effect at once instead of up to 15 minutes later. That costs a few indexed reads per request.

**Refresh tokens are stored only as SHA-256 hashes.** Each refresh token works once. If a used one comes back, someone
holds a copy, so the whole session is revoked and every company the user belongs to gets a critical audit event. A row lock lets only one of several simultaneous uses win; the
browser must therefore send one refresh at a time across tabs. A session ends after 1 idle hour or 24 hours in total.

**Passwords use Argon2id** with 64 MiB, 3 passes and 4 lanes, RFC 9106's second recommended setting. New passwords
need at least 15 characters, with an uppercase letter, a lowercase letter, a number and a special character. Anything that
is not a letter or a number counts as special, spaces too. Signing in has no such rules, so older passwords keep working.

**Leaked passwords are refused** at sign-up, by reset links, invitations and password changes. Only the first 5 of the 40
characters of the password's SHA-1 hash go to Have I Been Pwned, which hundreds of other leaked passwords share.

*If the service cannot be reached within 2 seconds, the password is accepted.* Otherwise an outage elsewhere would stop
people signing up or recovering an account, and the five rules above still apply. The audit event records
`leak_check: unknown`, except for people joining by invitation, whose event does not include it.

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

**Dangerous actions require step-up verification.** The step-up token lasts 5 minutes and only works with the session, user
and company it was made for. Users with an enrolled WebAuthn/passkey platform biometric (`src/auth/webauthn.ts`) can complete sign-in and step-up with single-use DB-backed cryptographic challenges and clone-count checks, alongside recovery codes; accounts without biometric enrollment fall back to password re-confirmation, where wrong passwords count towards the sign-in lockout.

*Limit:* a step-up token can be reused within its 5-minute window before expiring.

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

**A rewritten database is caught from outside.** Someone who controls the whole database can edit an event, recompute every
hash after it and pass the chain's own check. So the newest hash of each company is signed and copied to a store they do not
control, and each check compares the two. Before anchoring again, the job checks that the last anchor still fits, so a
rewrite cannot be covered by a newer anchor. The chain of events without a company is anchored too.

*Limit:* changes to events newer than the last anchor can go unnoticed, so the interval (15 minutes) is the window. Someone
with both the database and the app's secrets can sign false anchors for new events, but cannot replace older ones under
Object Lock. The `file` store notices edited or removed lines but not lines cut off the end, so production refuses it.

**Browsers may do nothing with an answer but read it.** Every response, errors included, has a Content Security Policy that
blocks everything, `X-Frame-Options: DENY`, `nosniff`, no referrer and, on https, HSTS for two years including subdomains.

**Only `APP_ORIGIN` can read answers or change anything.** CSRF is stopped three times: the refresh cookie is
`SameSite=Strict`, anything but `GET` needs the dashboard's `Origin`, and bodies must be JSON. On https the cookie is named
`__Secure-sentinel_refresh`, so nobody can plant one over plain http. Bodies over 16 KB get 413. Only a profile photo may
have 65 KB.

**A profile photo can only be a picture.** It is a `data:` URL of at most 64 KB, WebP, JPEG or PNG, and its first bytes must
match its type. SVG is refused because it can carry scripts. Only HR's Department Admin and Leadership
can change one, 20 an hour, in their own company, and only Leadership one of Leadership. Each change is in the audit log with its type and size but not the picture.

*Limit:* `GET /members` returns the photos inside the list, so a full page of large photos weighs a few megabytes. With many
people, move them to a file store.

**Old sign-in data is deleted daily.** Sign-in attempts and ended sessions go after 30 days, used links after 7. The app role
cannot delete them itself: a database function does it with fixed times, so a compromised app cannot wipe recent traces.
