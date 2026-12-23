# sentinel-rbac

The backend for a multi-company RBAC dashboard with a tamper-evident audit log. Built so far: the database
foundation (module 1) and authentication (module 2). PostgreSQL 18, Drizzle ORM, Hono and TypeScript.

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
| `src/http/app.ts` | Routes and middleware |
| `test/attacks.test.ts` | Replay, guessing, account discovery, cross-company and forged-token tests |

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

`GET /v1/orgs/{orgId}/me/permissions` returns the user's permissions in one company. New company routes go in
`companyRoutes` in `src/http/app.ts`, which checks the token's company and the membership first.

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
edited, removed and cut-off events.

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

**Clean-up jobs are still needed** for `login_attempts` (personal data), expired `sessions` and `rate_limits`.
