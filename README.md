# Heimdall (`sentinel-rbac`)

A multi-tenant Zero-Trust RBAC & Security Operations Control Plane built with **PostgreSQL 18, Drizzle ORM, Hono, React, and TypeScript**. Each organization gets database-enforced tenant isolation (Row-Level Security), department-level policy enforcement (PEP/PDP), a tamper-evident SHA-256 audit chain with external HMAC anchoring, WebAuthn/passkey biometric MFA, and an instant HR offboarding kill-switch.

- **Live Demo & Public Breach Sandbox:** [heimdall.fahimrafi.dev](https://heimdall.fahimrafi.dev)
- **Architecture Case Study:** [fahimrafi.dev/projects/heimdall](https://fahimrafi.dev/projects/heimdall)
- **Security Design & Threat Model (with explicit limits):** [`docs/SECURITY_DESIGN.md`](docs/SECURITY_DESIGN.md)
- **Key Security Files:** [`src/control-plane/pdp.ts`](src/control-plane/pdp.ts) · [`src/control-plane/pep-proxy.ts`](src/control-plane/pep-proxy.ts) · [`test/control-plane-v2.test.ts`](test/control-plane-v2.test.ts)
- **Full Architecture & API Reference:** [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md)
- **Control Plane API Contract & Demo Personas:** [`docs/V2_API_CONTRACT.md`](docs/V2_API_CONTRACT.md)

## What It Enforces

- **Three-Layer Tenant Isolation:** `withContext()` binds every transaction to an `organization_id`, PostgreSQL 18 RLS filters all tenant tables, and the app role (`sentinel_app`) owns nothing and cannot bypass RLS.
- **Dual-Layer Department Silos (`/api/v2`):** A pure-function Policy Decision Point (`pdp.ts`) and enforcement proxy (`pep-proxy.ts`) evaluate every request before handlers run, backed by PostgreSQL RLS and a `policy_decisions` ledger. Refusals and security events join the SHA-256 audit chain and open SOC incidents.
- **Tamper-Evident SHA-256 Audit Chain + External HMAC Anchor:** Append-only database triggers compute `SHA-256(prev_hash + event)`. `verifyAuditChain()` detects modified, deleted, or injected rows and verifies the head against an external signed anchor store (File, S3 Object Lock, or Webhook).
- **Instant HR Offboarding Kill-Switch:** Offboarding increments `token_version`, revokes active sessions, refresh tokens, invitations, and JIT grants in one transaction so valid signed JWTs are rejected on the next request.
- **WebAuthn / Passkey Biometric MFA & Hardened Auth:** Single-use DB-backed WebAuthn challenges (`src/auth/webauthn.ts`) with sign-count clone detection and recovery codes, Argon2id (64 MiB), Have I Been Pwned k-anonymity checks, rotating `SameSite=Strict` refresh cookies, and 5-minute step-up re-authentication.
- **48-Hour Non-Self-Approvable JIT Access:** Time-bounded read-only cross-department grants checked live by both the proxy and RLS, with a database constraint preventing self-approval.

## Quickstart

Requires **Node 22.12+** and **Docker**.

```sh
# 1. Backend API + PostgreSQL 18
npm install
cp .env.example .env   # set JWT_SECRET and ANCHOR_SECRET (openssl rand -base64 32)
npm run db:up          # PostgreSQL 18 with owner + sentinel_app roles
npm run db:migrate
npm test               # runs against a scratch database
npm run dev            # API on http://localhost:3000

# 2. Frontend Console (second terminal)
cd web
npm install
npm test -- --run
npm run dev            # UI on http://localhost:5173
```

Optional demo workspace (`Bifrost Freight`): `npm run demo:seed` (read-only on public deployments; see [`docs/deploy.md`](docs/deploy.md)).

## Verification

- **660 automated tests total:**
  - **449 backend integration & security tests** (`npm test` against PostgreSQL 18): replay attacks, cross-tenant isolation, RBAC escalation, last-Owner protection, WebAuthn/passkey verification, audit tampering, CSV formula injection, JIT self-approval blocks, and HR kill-switch revocation.
  - **211 frontend tests** (`npm --prefix web test -- --run`): role switching, breach sandbox, alert feed, step-up flows, and UI contracts.

## Do the tests bite?

To prove the security suite actually catches regressions rather than passing vacuously, CI runs [`scripts/sabotage.mjs`](scripts/sabotage.mjs) against PostgreSQL 18 on every push. It removes 12 security checks one at a time, runs the targeted integration suites, verifies that each removal causes test failures, and restores the file:

1. Policy engine stops comparing `token_version`
2. v1 guard stops comparing `token_version`
3. Offboarding no longer increments `token_version`
4. Policy engine allows cross-department reads
5. Row security drops the department condition
6. Row security exposes audit events across companies
7. Policy engine allows self-approval
8. Database allows self-approved JIT access
9. Proxy skips post-decision membership re-check
10. Reused refresh token no longer revokes the session
11. Passkey clone detection disabled
12. Passkeys accepted without user verification

Run locally against your test Postgres instance: `node scripts/sabotage.mjs` (exits `1` if any of the 12 removals goes uncaught).

## Documentation

| Document | Contents |
| --- | --- |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | Full repo layout, Auth/Company/Control-Plane API tables, and threat-model deep dive |
| [`docs/V2_API_CONTRACT.md`](docs/V2_API_CONTRACT.md) | Every `/api/v2` endpoint, request/response shapes, and seeded demo personas |
| [`docs/deploy.md`](docs/deploy.md) | Production deployment checklist, external anchor setup, and cron jobs |
| [`web/README.md`](web/README.md) | Frontend architecture, Three.js Bifrost gate, and UI tests |

## How This Was Built

I directed the system architecture, PostgreSQL 18 RLS schema, PEP/PDP policy engine, security invariants, and verification strategy myself, using AI coding assistants (Claude) heavily to accelerate module implementation, migrations, and test-suite expansion. Every security invariant — RLS tenant boundaries, SHA-256 hash-chain triggers, WebAuthn verification, and offboarding token revocation — was reviewed and verified against live PostgreSQL 18 integration tests.

## License

[MIT](./LICENSE) © 2026 Fahim Ahmed Rafi
