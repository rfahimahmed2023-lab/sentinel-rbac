# sentinel-rbac

Module 1: the PostgreSQL foundation for a multi-company RBAC dashboard with a tamper-evident audit log.
PostgreSQL 18, Drizzle ORM and TypeScript.

## Run it

Needs Node 22 or later and Docker.

```sh
npm install
cp .env.example .env
npm run db:up        # PostgreSQL 18 with the two roles
npm run db:migrate
npm test             # uses a scratch database, never your data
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
| `src/auth/sessions.ts` | Session start, refresh token rotation, revocation |

To change the schema, edit `src/db/schema/`, run `npx drizzle-kit generate --name what_changed`, review the
SQL and commit it. For grants, triggers or functions use `npx drizzle-kit generate --custom --name what_changed`.
Never edit a migration that has been applied. New tables need their own grants, and every table with
`organization_id` needs row security: a test fails if it is missing.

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

**Tokens are stored only as SHA-256 hashes.** Each refresh token works once. If a used one comes back, someone
holds a copy, so the whole session is revoked. A row lock lets only one of several simultaneous uses win; the
browser must therefore send one refresh at a time across tabs. A session ends after 1 idle hour or 24 hours in total.

**Failed sign-ins are recorded even for unknown emails,** indexed by email, IP address and user, so the auth
module can slow down guessing. These rows hold personal data and need a clean-up job.
