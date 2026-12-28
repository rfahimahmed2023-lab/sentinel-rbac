/** What the API answers. Mirrors src/http in the backend. */

export const PERMISSIONS = [
  "org.read", "org.manage", "members.read", "members.invite", "members.update", "members.remove",
  "roles.read", "roles.manage", "roles.assign", "audit.read", "audit.export",
] as const;
export type Permission = (typeof PERMISSIONS)[number];
export type SystemRole = "owner" | "admin" | "auditor" | "member";
export type Severity = "info" | "warning" | "critical";

/** `demo` marks one of the shared accounts of the public demo, for which the server refuses every change. */
export interface TokenResponse { accessToken: string; expiresIn: number; organizationId: string | null; demo?: true }
export interface Company { id: string; name: string; slug: string }
export interface Me { user: { id: string; email: string; name: string; avatarUrl: string | null }; organizations: Company[]; activeOrganizationId: string | null }
export interface Role { id: string; name: string; description: string | null; systemRole: SystemRole | null; permissions: Permission[] }
export interface Member {
  id: string; userId: string; name: string; email: string; avatarUrl: string | null; status: "active" | "suspended"; joinedAt: string;
  roles: { id: string; name: string }[];
}
export interface Invitation { id: string; email: string; roleId: string; invitedBy: string | null; createdAt: string; expiresAt: string }
export interface Session { id: string; ip: string | null; userAgent: string | null; createdAt: string; lastSeenAt: string; current: boolean }

export interface AuditEvent {
  sequence: number; id: string; createdAt: string; severity: Severity; action: string;
  outcome: "success" | "denied" | "failure"; actorType: "user" | "system" | "anonymous"; actorId: string | null;
  sessionId: string | null; targetType: string | null; targetId: string | null; changes: Record<string, unknown>;
  ip: string | null; userAgent: string | null; requestId: string | null; previousHash: string; hash: string;
}
export interface AuditFilters {
  action?: string | undefined; actorId?: string | undefined; severity?: Severity | undefined;
  from?: string | undefined; to?: string | undefined;
}

export type AnchorReport =
  | { status: "matched" | "mismatch"; sequence: number; anchoredAt: string }
  | { status: "none" | "unavailable" | "untrusted" };
export type BrokenReason = "content_changed" | "event_missing" | "unexpected_event" | "anchor_mismatch" | "anchor_untrusted";
export type Verification =
  | { valid: true; verifiedCount: number; headHash: string; anchor: AnchorReport }
  | {
      valid: false; brokenAtSequence: number | null; reason: BrokenReason;
      expectedHash: string | null; actualHash: string | null; anchor: AnchorReport;
    };

// ---------------------------------------------------------------- Heimdall v2. Mirrors docs/V2_API_CONTRACT.md.

export const DEPARTMENTS = ["engineering", "hr", "finance", "it", "executive"] as const;
export type Department = (typeof DEPARTMENTS)[number];
export const TIERS = ["member", "admin", "dept_admin", "leadership"] as const;
export type WorkspaceTier = (typeof TIERS)[number];
export type PolicySeverity = "info" | "warning" | "high" | "critical";
export interface Person { membershipId: string; name: string }

export interface Colleague {
  membershipId: string; userId: string; name: string; email: string; department: Department; workspaceTier: WorkspaceTier;
  status: "active" | "suspended"; offboardedAt: string | null; isMe: boolean;
}
export interface Offboarded {
  membershipId: string; offboardedAt: string; tokenVersion: number; sessionsRevoked: number; refreshTokensRevoked: number;
  deskSessionsClosed: number; jitGrantsRevoked: number;
}
export interface DeskSession { id: string; clockedInAt: string; clockedOutAt: string | null }
export interface DeskStatus { clockedIn: boolean; current: DeskSession | null; recent: DeskSession[] }

export type WorkStatus = "todo" | "in_progress" | "done" | "cancelled";
export interface WorkItem {
  id: string; scope: "personal" | "team"; department: Department; title: string; description: string; status: WorkStatus;
  assignee: Person | null; createdBy: Person | null; dueAt: string | null; createdAt: string; updatedAt: string;
}
export interface NewWorkItem { scope: "personal" | "team"; title: string; description?: string; dueAt?: string; department?: Department; assigneeMembershipId?: string }
export interface WorkItemChange { title?: string; description?: string; status?: WorkStatus; dueAt?: string | null; assigneeMembershipId?: string | null }

export type NewApproval =
  | { kind: "timecard"; details: { periodStart: string; periodEnd: string; hours: number; note?: string } }
  | { kind: "expense"; amountCents: number; details: { purpose: string } }
  | { kind: "project_access"; details: { project: string; reason: string } };
export type Approval = NewApproval & {
  id: string; department: Department; status: "pending" | "approved" | "rejected"; amountCents: number | null;
  requester: Person; approver: Person | null; createdAt: string; decidedAt: string | null;
};

export type RecordData = Record<string, string | number | boolean | null>;
export interface DepartmentRecord { id: string; department: Department; title: string; data: RecordData; createdBy: Person | null; createdAt: string; updatedAt: string }

export interface PolicyException {
  id: string; ruleId: string; targetDepartment: Department | null; justification: string; status: "pending" | "approved";
  requester: Person; approver: Person | null; expiresAt: string; createdAt: string; decidedAt: string | null;
  auditEventId: string | null; policyDecisionId: string | null;
}
export interface JitRequest {
  id: string; status: "pending" | "approved" | "rejected" | "revoked" | "expired"; targetDepartment: Department; reason: string;
  durationMinutes: number; requester: Person; approver: Person | null; createdAt: string; decidedAt: string | null; revokedAt: string | null;
  expiresAt: string | null;
}

export type IncidentStatus = "open" | "investigating" | "contained" | "resolved";
export interface Incident {
  id: string; status: IncidentStatus; severity: PolicySeverity; summary: string; resolutionNote: string | null; resolvedAt: string | null;
  createdAt: string; updatedAt: string; evidenceHash: string; evidenceIntact: boolean;
  auditEvent: { id: string; sequence: number; action: string; createdAt: string; hash: string; previousHash: string };
  policyDecision: {
    id: string; decision: "DENY"; ruleId: string; actorUserId: string; actorName: string; actorDepartment: Department | null;
    targetDepartment: Department | null; resourcePath: string; latencyUs: number; reason: string;
  };
}
export interface Posture {
  activeDeskSessions: number; activeJitGrants: number; incidents: Record<IncidentStatus, number>;
  decisions24h: { allow: number; deny: number; p50LatencyUs: number | null; p95LatencyUs: number | null };
  chain: { sequence: number; headHash: string | null; headVerified: boolean; lastFullCheck: { valid: boolean; checkedAt: string } | null };
}
export interface PolicyDecision {
  id: string; decision: "ALLOW" | "DENY"; ruleId: string; severity: PolicySeverity; actorUserId: string; actorDepartment: Department | null;
  targetDepartment: Department | null; resourcePath: string; latencyUs: number; reason: string; simulated: boolean; createdAt: string;
}

export type BreachScenario = "offboard_jwt_replay" | "hr_read_finance" | "jit_self_approve" | "audit_row_tamper";
export interface ChainDiff {
  sequence: number; action: string; tamperedField: string; originalValue: string; tamperedValue: string;
  expectedHash: string; actualHash: string; nextEventPreviousHash: string;
}
export interface BreachVerdict {
  scenario: BreachScenario; decision: "DENY"; ruleId: string; severity: PolicySeverity; latencyUs: number; reason: string;
  httpStatus: 401 | 403 | 409; chainDiff?: ChainDiff;
}
