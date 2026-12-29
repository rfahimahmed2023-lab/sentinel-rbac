# Heimdall (`sentinel-rbac`) — Security Design & Threat Model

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
