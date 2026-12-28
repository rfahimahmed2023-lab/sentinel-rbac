/**
 * The policy decision point. It decides and does nothing else: no database, no clock, no request. The same input always
 * gives the same answer, so every rule can be tested without a server. pep-proxy.ts gathers the facts and acts on it.
 */
import type { department, membershipStatus, policyDecision, policySeverity, workspaceTier } from "../db/schema/index.js";

export type Department = (typeof department.enumValues)[number];
export type WorkspaceTier = (typeof workspaceTier.enumValues)[number];
export type Severity = (typeof policySeverity.enumValues)[number];

export type PolicyAction = "records.read" | "request.decide" | "hr.offboard" | "decisions.read" | "breach.simulate";

/** As it is in the database now, not as it was when the token was issued. */
export interface LiveMembership {
  id: string;
  status: (typeof membershipStatus.enumValues)[number];
  offboardedAt: Date | null;
  tokenVersion: number;
  department: Department;
  workspaceTier: WorkspaceTier;
}

export interface PolicyInput {
  /** From the verified access token. */
  actor: { userId: string; tokenVersion: number };
  /** Null for someone who does not belong to the token's company. */
  membership: LiveMembership | null;
  liveSessionValid: boolean;
  /** The department whose data or people the action touches. Null if it touches none. */
  targetDepartment: Department | null;
  action: PolicyAction;
  /** A just-in-time grant for the target department is open right now. */
  activeJitGrant: boolean;
  hasRecentStepUp: boolean;
  /** For request.decide: who asked. */
  requesterMembershipId?: string;
}

export interface PolicyResult {
  decision: (typeof policyDecision.enumValues)[number];
  ruleId: string;
  severity: Severity;
  /** For the ledger. The caller never sees it. */
  reason: string;
}

const allow = (ruleId: string, reason: string): PolicyResult => ({ decision: "ALLOW", ruleId, severity: "info", reason });
const deny = (ruleId: string, severity: Severity, reason: string): PolicyResult => ({ decision: "DENY", ruleId, severity, reason });

export const isPeopleAuthority = ({ department, workspaceTier }: Pick<LiveMembership, "department" | "workspaceTier">) =>
  workspaceTier === "leadership" || (workspaceTier === "dept_admin" && department === "hr");

/** The first rule that applies decides, and whatever no rule allows is denied. */
export function evaluate(input: PolicyInput): PolicyResult {
  const { actor, membership, targetDepartment, action } = input;

  // Who is asking. The kill-switch ends the session as well, so its own mark is looked at first to name the real cause.
  if (!membership) return deny("membership.none", "warning", "Does not belong to the company the token names.");
  if (membership.offboardedAt) return deny("session.offboarded_replay", "critical", "A token issued before the person was offboarded was used again.");
  if (actor.tokenVersion !== membership.tokenVersion) return deny("session.stale_token_version", "critical", "The token's version has been revoked.");
  if (membership.status !== "active") return deny("membership.suspended", "warning", "The membership is suspended.");
  if (!input.liveSessionValid) return deny("session.not_live", "warning", "The session behind the token has ended.");

  const leadership = membership.workspaceTier === "leadership";
  const own = targetDepartment === membership.department;
  const crossDepartment = () => deny("department.cross_department", "high",
    `${membership.department} ${membership.workspaceTier} reached for ${targetDepartment} without a grant.`);

  switch (action) {
    case "records.read":
      if (leadership) return allow("department.leadership", "Leadership may read every department.");
      if (own) return allow("department.own", "Their own department.");
      if (input.activeJitGrant) return allow("department.jit_grant", "An approved just-in-time grant is open.");
      return crossDepartment();

    case "request.decide":
      if (!input.requesterMembershipId) return deny("approval.unknown_requester", "warning", "Nobody can say whose request this is.");
      if (input.requesterMembershipId === membership.id) return deny("approval.self_approval", "critical", "Tried to decide their own request.");
      if (leadership) return allow("approval.leadership", "Leadership may decide every request.");
      if (!own) return crossDepartment();
      if (membership.workspaceTier === "member") return deny("approval.requires_admin", "warning", "Only an Admin may decide requests.");
      return allow("approval.department_admin", "An Admin of the department.");

    case "hr.offboard":
      if (!isPeopleAuthority(membership)) {
        return own ? deny("offboard.not_authorized", "warning", "Only the HR department's admin or Leadership may offboard.") : crossDepartment();
      }
      if (!input.hasRecentStepUp) return deny("step_up.required", "warning", "No password check in the last five minutes.");
      return allow("offboard.authorized", "HR's admin or Leadership, with a fresh password check.");

    case "decisions.read":
      if (leadership || membership.workspaceTier === "dept_admin") return allow("decisions.admin", "May see the decision ledger.");
      return deny("decisions.requires_dept_admin", "warning", "Only department admins and Leadership may see the decision ledger.");

    case "breach.simulate":
      return allow("simulation.member", "Every active member may rehearse a breach.");

    default:
      return deny("action.unknown", "warning", "No policy covers this action.");
  }
}
