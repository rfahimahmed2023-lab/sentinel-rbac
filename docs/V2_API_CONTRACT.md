# Heimdall v2 API contract

For the Milestone 2 frontend. A test fails if a route is missing here. The shapes are TypeScript; `iso` is a UTC time such as
`"2026-12-28T07:27:53.990Z"`, `date` is `"2026-12-20"`, `uuid` is a string.

## Calling it

| | |
| --- | --- |
| Base | `/api/v2` on the same server as `/v1`. Sign-in, refresh and step-up stay under `/v1/auth` |
| Access token | `Authorization: Bearer <accessToken>` from `POST /v1/auth/login`. It names one company, so no path does |
| Step-up | Routes marked **password** need `X-Step-Up-Token` from `POST /v1/auth/step-up` with `{ password }`. Valid for 5 minutes |
| Changes | Everything but `GET` needs `Content-Type: application/json` if it has a body, and the dashboard's `Origin` (browsers send it) |
| Strict | An unknown field or query parameter is a 400. Bodies are at most 16 KB, or 65 KB where a photo can be sent |
| Lists | Newest first. `limit` is 1 to 100, normally 50. Only `/ems/members` has further pages |

Every error is `{ "error": { "code": string, "message": string } }`. The message can be shown to people.

| Status | `code` | Meaning |
| --- | --- | --- |
| 400 | `invalid_request` | The message starts with the field, such as `amountCents: ...` |
| 401 | `not_signed_in` | Token expired, session ended, or **offboarded**. Try `/v1/auth/refresh` once, then go to sign-in |
| 403 | `forbidden` | The policy says no. It is in the ledger and the audit log |
| 403 | `step_up_required` | Ask for the password, then send the same request again |
| 403 | `demo_account` | A public demo account tried to change something |
| 404 | `not_found` | Does not exist, or this person may not know that it does |
| 409 | see each route | The state does not allow it, for example because somebody else was faster. Reload |
| 429 | `too_many_attempts` | Wait `Retry-After` seconds. Also after 100 refusals in 15 minutes |

## People and tiers

```ts
type Department = "engineering" | "hr" | "finance" | "it" | "executive";
type WorkspaceTier = "member" | "admin" | "dept_admin" | "leadership"; // Show as: Member, Admin, Department Admin, Leadership
type Person = { membershipId: uuid; name: string };
```

"Auditor" below is the role of the v1 console (`GET /v1/orgs/{orgId}/me/permissions` tells whether someone has it: they hold
`audit.read` without `members.invite`).

| May | Member | Admin | Department Admin | Leadership | Others |
| --- | --- | --- | --- | --- | --- |
| Use desk, directory, own requests | yes | yes | yes | yes | |
| Read and change team work | own dept | own dept | own dept | all | |
| Read department records | own dept | own dept | own dept | all | With an open grant |
| Write department records | | | own dept | all | Never with a grant |
| Decide approvals, never their own | | own dept, expenses up to 50 000 cents | own dept | all | |
| Decide just-in-time requests, never their own | | | for their dept | all | |
| Revoke a grant | | | for their dept | all | HR's Department Admin |
| Place and offboard people | | | HR only | all | |
| Change a name or photo, their own included | | | HR only, but not Leadership's | all | |
| Policy exceptions | | | | yes | |
| Decision feed | | | about their dept | all | |
| See incidents and posture | | | IT only | yes | Auditor |
| Work on incidents, never one they caused | | | IT only | yes | Auditor |

## Workspace

### `GET /api/v2/ems/members`
Query `limit`, `after`. The directory. The entry with `isMe` holds the signed-in person's own department and tier: load it after sign-in.
```ts
{ members: { membershipId: uuid; userId: uuid; name: string; email: string; department: Department; workspaceTier: WorkspaceTier;
    status: "active" | "suspended"; offboardedAt: iso | null; isMe: boolean }[];
  next: uuid | null } // Send as `after`
```

### `PATCH /api/v2/ems/members/:membershipId/placement` · **password**
Body `{ department: Department; workspaceTier: WorkspaceTier }`, both required. Returns `{ membershipId, department, workspaceTier }`.
Works at once, without a new token. 403 for one's own placement, for HR giving `leadership`, and for HR moving Leadership or an
Owner. 409 `already_offboarded`.

### `PATCH /api/v2/ems/members/:membershipId/identity`
The corporate identity: the name and photo a person has in this company. PDP action `identity.update`. Only HR's Department Admin and
Leadership, for anyone in the company and for themselves. The identity of an Owner or a member of Leadership is for Leadership alone.
```ts
// Body: { name?: string; avatarUrl?: string | null } — at least one. null removes the photo
{ membershipId: uuid; name: string; avatarUrl: string | null }
```
`name` has up to 100 characters. `avatarUrl` is a `data:` URL of a WebP, JPEG or PNG picture up to about 48 KB. 409 `already_offboarded`.
429 after 20 photos or 60 names an hour.

- **Everyone else gets 403 `forbidden`, and each try opens a high incident** (`identity.not_authorized`). So does HR trying
  it on Leadership (`identity.leadership_only`). Show no control where it would be refused.
- `PATCH` and `DELETE /v1/auth/me/avatar`, with which people once changed their own photo, pass the same decision.
- The log gets `identity.name_updated` with the name before and after, and `identity.avatar_updated` or `identity.avatar_removed` with
  type and size before and after, never the picture. The target is the user, and `changes.membership_id` the membership.
- Each company has its own name and photo of a person. No other company sees a change, and `GET /v1/auth/me` answers for the open one.

### `POST /api/v2/ems/hr/offboard/:membershipId` · **password**
No body. The kill-switch: it cannot be undone. To bring someone back, remove the member in the v1 console and invite them again.
```ts
{ membershipId: uuid; offboardedAt: iso; tokenVersion: number; sessionsRevoked: number; refreshTokensRevoked: number;
  deskSessionsClosed: number; jitGrantsRevoked: number }
```
409 `cannot_offboard_yourself`, `already_offboarded`, `last_owner`.

### `GET /api/v2/ems/desk/status`
### `POST /api/v2/ems/desk/clock-in` → 201
### `POST /api/v2/ems/desk/clock-out`
```ts
type DeskSession = { id: uuid; clockedInAt: iso; clockedOutAt: iso | null };
// status:              { clockedIn: boolean; current: DeskSession | null; recent: DeskSession[] } — the last 7 that ended
// clock-in, clock-out: DeskSession
```
409 `already_clocked_in`, `not_clocked_in`.

### `GET /api/v2/ems/work-items`
Query `limit`, `status`, `department`, `scope`. Returns `{ workItems: WorkItem[] }`.
### `POST /api/v2/ems/work-items` → 201 `WorkItem`
### `PATCH /api/v2/ems/work-items/:id` → `WorkItem`
```ts
type WorkItem = { id: uuid; scope: "personal" | "team"; department: Department; title: string; description: string;
  status: "todo" | "in_progress" | "done" | "cancelled"; assignee: Person | null; createdBy: Person | null;
  dueAt: iso | null; createdAt: iso; updatedAt: iso };
// POST:  { title; description?; dueAt?; scope?: "team" (default); department?: own (default); assigneeMembershipId? }
//        { title; description?; dueAt?; scope: "personal" }     — for oneself, seen by nobody else
// PATCH: { title?; description?; status?; dueAt?; assigneeMembershipId? } — at least one. null clears dueAt and the assignee
```
`title` up to 100 characters, `description` up to 2000. Another `department` is for Leadership. 400 `invalid_assignee`: choose an
active member of the item's department.

### `GET /api/v2/ems/approvals`
Query `limit`, `status`, `kind`. One's own, and those one may decide. Returns `{ approvals: Approval[] }`.
### `POST /api/v2/ems/approvals` → 201 `Approval`
### `POST /api/v2/ems/approvals/:id/decide` → `Approval`
```ts
type Approval = { id: uuid; department: Department; status: "pending" | "approved" | "rejected"; requester: Person;
  approver: Person | null; createdAt: iso; decidedAt: iso | null } & NewApproval & { amountCents: number | null };
type NewApproval = // The body of POST. The department is the requester's own
  | { kind: "timecard"; details: { periodStart: date; periodEnd: date; hours: number; note?: string } }
  | { kind: "expense"; amountCents: number; details: { purpose: string } }
  | { kind: "project_access"; details: { project: string; reason: string } };
// decide: { decision: "approve" | "reject" }
```
Hide the buttons on one's own requests: trying is refused and opens a critical incident. An expense above 50 000 cents is `forbidden`
for an Admin. 409 `already_decided`.

### `GET /api/v2/departments/:department/records`
Query `limit`. Returns `{ records: DepartmentRecord[] }`. This is the request to show a blocked read with.
### `POST /api/v2/departments/:department/records` → 201 `DepartmentRecord`
### `PATCH /api/v2/departments/:department/records/:id` → `DepartmentRecord`
```ts
type DepartmentRecord = { id: uuid; department: Department; title: string; data: Record<string, string | number | boolean | null>;
  createdBy: Person | null; createdAt: iso; updatedAt: iso };
// POST: { title; data? }    PATCH: { title?; data? } — at least one. data replaces the whole object
```

### `GET /api/v2/ems/policy-exceptions`
Query `limit`, `status`. Returns `{ exceptions: PolicyException[] }`.
### `POST /api/v2/ems/policy-exceptions` → 201 `PolicyException`
### `POST /api/v2/ems/policy-exceptions/:id/approve` · **password** → `PolicyException`
```ts
type PolicyException = { id: uuid; ruleId: string; targetDepartment: Department | null; justification: string;
  status: "pending" | "approved"; requester: Person; approver: Person | null; expiresAt: iso; createdAt: iso; decidedAt: iso | null;
  auditEventId: uuid | null; policyDecisionId: uuid | null }; // The two records of the approval
// POST: { ruleId: "department.cross_department"; targetDepartment?: Department | null; justification: string (10+); expiresAt: iso }
```
`approve` has no body and needs a *second* member of Leadership. 409 `not_pending`: decided already, or run out. An approved exception
is a record. The decision point does not act on it yet.

## Just-in-time access

### `GET /api/v2/jit/requests`
Query `limit`, `status`. One's own, those for one's department as its Department Admin, and all for Leadership and HR's Department Admin.
Returns `{ requests: JitRequest[] }`.
### `POST /api/v2/jit/requests` → 201 `JitRequest`
### `POST /api/v2/jit/requests/:id/decide` → `JitRequest`
### `POST /api/v2/jit/requests/:id/revoke` → `JitRequest`
```ts
type JitRequest = { id: uuid; status: "pending" | "approved" | "rejected" | "revoked" | "expired"; targetDepartment: Department;
  reason: string; durationMinutes: number; requester: Person; approver: Person | null;
  createdAt: iso; decidedAt: iso | null; revokedAt: iso | null;
  expiresAt: iso | null }; // Set with the decision: count down to it
// POST: { targetDepartment; reason: string (10+); durationMinutes: 15..2880 }    decide: { decision: "approve" | "reject" }
```
`revoke` has no body. The time runs from the approval. The next request after an approval, a revocation or the last minute already
gets the new answer. 409 `access_not_needed` (own department, or Leadership), `already_requested`, `already_decided`, `not_active`.
20 requests an hour.

## Security operations

### `GET /api/v2/soc/incidents`
Query `limit`, `status`, `severity`. Returns `{ incidents: Incident[] }`.
### `PATCH /api/v2/soc/incidents/:id` → `Incident`
```ts
type Severity = "info" | "warning" | "high" | "critical"; // Incidents are high or critical
type Incident = { id: uuid; status: "open" | "investigating" | "contained" | "resolved"; severity: Severity; summary: string;
  resolutionNote: string | null; resolvedAt: iso | null; createdAt: iso; updatedAt: iso;
  evidenceHash: string;     // SHA-256 in hex, copied when the incident opened
  evidenceIntact: boolean;  // false: the audit event was changed since. Show this loudly
  auditEvent: { id: uuid; sequence: number; action: string; createdAt: iso; hash: string; previousHash: string };
  policyDecision: { id: uuid; decision: "DENY"; ruleId: string; actorUserId: uuid; actorName: string; actorDepartment: Department | null;
    targetDepartment: Department | null; resourcePath: string; latencyUs: number; reason: string } };
// PATCH: { status: "investigating" | "contained" | "resolved"; resolutionNote?: string (10+) } — required for "resolved"
```
One step at a time: open, investigating, contained, resolved. Anything else is 409 `invalid_transition`.

Nobody works on an incident they caused, Leadership included: 403 `forbidden`, and the attempt opens a critical incident of its own. Hide
the buttons where `policyDecision.actorUserId` is the signed-in person. A company with only one responder needs an Auditor for these.

### `GET /api/v2/soc/posture`
```ts
{ activeDeskSessions: number; activeJitGrants: number;
  incidents: { open: number; investigating: number; contained: number; resolved: number };
  decisions24h: { allow: number; deny: number; p50LatencyUs: number | null; p95LatencyUs: number | null }; // Without rehearsals
  chain: { sequence: number; headHash: string | null;
    headVerified: boolean;  // The newest event, recomputed for this answer
    lastFullCheck: { valid: boolean; checkedAt: string } | null } } // The last POST /v1/orgs/{orgId}/audit-events/verify
```

### `GET /api/v2/control-plane/decisions`
Query `limit`. The live feed of the proxy. It leaves out its own polling, but not that of other screens: every request to `/api/v2` is a
decision. Poll each screen every 5 seconds or slower (120 requests a minute at most, as for the posture).
```ts
{ decisions: { id: uuid; decision: "ALLOW" | "DENY"; ruleId: string; severity: Severity; actorUserId: uuid; actorDepartment: Department | null;
    targetDepartment: Department | null; resourcePath: string; latencyUs: number; reason: string; simulated: boolean; createdAt: iso }[] }
```

### `POST /api/v2/control-plane/simulate`
For someone signed in. Body `{ scenario: "cross_department_read" | "offboarded_token_replay" | "self_approval" }`. 30 in 10 minutes. It is
logged as a rehearsal and opens no incident.
```ts
{ scenario: string; simulated: true; decision: "DENY"; ruleId: string; severity: Severity; reason: string; targetDepartment: Department;
  latencyUs: number; decisionId: uuid; auditEventId: uuid }
```

## Public breach sandbox

### `POST /api/v2/public/breach-demo`
No account and no token. Nothing is written. 20 a minute for each address. The answer is always **200**; `httpStatus` is what the
attacker would have got.
```ts
// Body: { scenario: "offboard_jwt_replay" | "hr_read_finance" | "jit_self_approve" | "audit_row_tamper" }
{ scenario: string; decision: "DENY"; ruleId: string; severity: Severity; latencyUs: number; reason: string; httpStatus: 401 | 403 | 409;
  chainDiff?: { sequence: number; action: string; tamperedField: string; originalValue: string; tamperedValue: string;
    expectedHash: string; actualHash: string; nextEventPreviousHash: string } } // Only for audit_row_tamper
```

| Scenario | `ruleId` | `severity` | `httpStatus` |
| --- | --- | --- | --- |
| `offboard_jwt_replay` | `session.offboarded_replay` | critical | 401 |
| `hr_read_finance` | `department.cross_department` | high | 403 |
| `jit_self_approve` | `approval.self_approval` | critical | 403 |
| `audit_row_tamper` | `audit.chain_broken` | critical | 409 |

## Demo personas

`npm run db:migrate`, then `npm run demo:seed`. All have the password `Heimdall!Demo2026`. Running the seed again puts everyone back in
their place and brings back anyone who was offboarded.

| Email | Name | Department, tier | v1 role | Good for |
| --- | --- | --- | --- | --- |
| `fahim@heimdall.example` | Fahim Ahmed Rafi | executive, leadership | Owner | Everything. Asked for the open policy exception |
| `freya@heimdall.example` | Freya Lindqvist | executive, leadership | Member | Approving that exception as the second leader |
| `tomas@heimdall.example` | Tomás Okafor | engineering, admin | Admin | Deciding Dev's expense and project access |
| `sofia@heimdall.example` | Sofia Marchetti | hr, dept_admin | Member | Placing and offboarding people |
| `marcus@heimdall.example` | Marcus Webb | finance, dept_admin | Member | Deciding Dev's just-in-time request |
| `priya@heimdall.example` | Priya Nair | it, dept_admin | Member | Working on the open incident |
| `dev@heimdall.example` | Dev Raman | engineering, member | Member | Being refused, asking for access, submitting |
| `demo@heimdall.example` | Demo Visitor | engineering, member | Auditor | Incidents and posture as an Auditor |

**On a public server these accounts can only look.** Every change gets 403 `demo_account`, except `simulate`. So the buttons above work on a
developer's machine only; the login answer has `demo: true` where they do not.
