/**
 * The policy decision point. It decides and does nothing else: no database, no clock, no request. The same input always
 * gives the same answer, so every rule can be tested without a server. pep-proxy.ts gathers the facts and acts on it.
 */
import type { department, membershipStatus, policyDecision, policySeverity, workspaceTier } from "../db/schema/index.js";

export type Department = (typeof department.enumValues)[number];
export type WorkspaceTier = (typeof workspaceTier.enumValues)[number];
export type Severity = (typeof policySeverity.enumValues)[number];

export type PolicyAction =
  /** What everyone in the workspace may do for themselves. Row security decides what each of them sees. */
  | "workspace.use"
  | "work.write" | "records.read" | "records.write" | "request.decide"
  | "jit.decide" | "jit.revoke"
  | "placement.set" | "hr.offboard" | "identity.update"
  | "exception.manage" | "exception.approve"
  | "soc.respond" | "soc.triage" | "decisions.read" | "breach.simulate";

/** An Admin may approve expenses up to this amount. Above it, the department's admin or Leadership decides. */
export const ADMIN_EXPENSE_LIMIT_CENTS = 50_000;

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
  /** For everything that one person asks for and another decides: who asked. */
  requesterMembershipId?: string;
  /** For request.decide, if it is an expense. */
  amountCents?: number;
  /** For placement.set and identity.update: whom it is about. */
  subjectMembershipId?: string;
  /** For placement.set. */
  intoLeadership?: boolean;
  /** For identity.update: they are an Owner or in Leadership. */
  subjectInLeadership?: boolean;
  /** For soc.triage: whose refused request opened the incident. */
  causedByUserId?: string;
  /** Has the Auditor role of the v1 console. */
  isAuditor?: boolean;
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

/** What is wrong with the identity itself, whatever it wants. Undefined if nothing is. */
export function identityProblem({ actor, membership, liveSessionValid }: Pick<PolicyInput, "actor" | "membership" | "liveSessionValid">) {
  // The kill-switch ends the session as well, so its own mark is looked at first to name the real cause.
  if (!membership) return deny("membership.none", "warning", "Does not belong to the company the token names.");
  if (membership.offboardedAt) return deny("session.offboarded_replay", "critical", "A token issued before the person was offboarded was used again.");
  if (actor.tokenVersion !== membership.tokenVersion) return deny("session.stale_token_version", "critical", "The token's version has been revoked.");
  if (membership.status !== "active") return deny("membership.suspended", "warning", "The membership is suspended.");
  if (!liveSessionValid) return deny("session.not_live", "warning", "The session behind the token has ended.");
  return undefined;
}

/** The first rule that applies decides, and whatever no rule allows is denied. */
export function evaluate(input: PolicyInput): PolicyResult {
  const { actor, membership, targetDepartment, action } = input;
  const problem = identityProblem(input);
  if (problem) return problem;
  if (!membership) return deny("membership.none", "warning", "Does not belong to the company the token names."); // For the compiler: identityProblem() caught it.

  const leadership = membership.workspaceTier === "leadership";
  const own = targetDepartment === membership.department;
  const crossDepartment = () => deny("department.cross_department", "high",
    `${membership.department} ${membership.workspaceTier} reached for ${targetDepartment} without a grant.`);
  const departmentAdmin = own && membership.workspaceTier === "dept_admin";
  const stepUp = () => deny("step_up.required", "warning", "No password check in the last five minutes.");
  const ownRequest = () => {
    if (!input.requesterMembershipId) return deny("approval.unknown_requester", "warning", "Nobody can say whose request this is.");
    if (input.requesterMembershipId === membership.id) return deny("approval.self_approval", "critical", "Tried to decide their own request.");
    return undefined;
  };

  switch (action) {
    case "workspace.use":
      return allow("workspace.member", "Every active member may use the workspace.");

    case "work.write":
      if (targetDepartment === null) return allow("work.personal", "Their own personal work.");
      if (leadership) return allow("department.leadership", "Leadership may work in every department.");
      return own ? allow("department.own", "Their own department.") : crossDepartment();

    case "records.read":
      if (leadership) return allow("department.leadership", "Leadership may read every department.");
      if (own) return allow("department.own", "Their own department.");
      if (input.activeJitGrant) return allow("department.jit_grant", "An approved just-in-time grant is open.");
      return crossDepartment();

    case "records.write":
      if (leadership) return allow("department.leadership", "Leadership may write in every department.");
      if (departmentAdmin) return allow("records.department_admin", "The department's own admin.");
      if (own) return deny("records.requires_dept_admin", "warning", "Only the department's admin or Leadership may write its records.");
      if (input.activeJitGrant) return deny("records.grant_is_read_only", "high", "Tried to write with a grant that only reads.");
      return crossDepartment();

    case "request.decide": {
      const problem = ownRequest();
      if (problem) return problem;
      if (leadership) return allow("approval.leadership", "Leadership may decide every request.");
      if (!own) return crossDepartment();
      if (membership.workspaceTier === "member") return deny("approval.requires_admin", "warning", "Only an Admin may decide requests.");
      if (!departmentAdmin && (input.amountCents ?? 0) > ADMIN_EXPENSE_LIMIT_CENTS) {
        return deny("approval.over_admin_limit", "warning", "The expense is above what an Admin may decide.");
      }
      return allow("approval.department_admin", "An Admin of the department.");
    }

    case "jit.decide":
      return ownRequest() ?? (leadership || departmentAdmin
        ? allow("jit.target_admin", "The target department's admin or Leadership.")
        : deny("jit.requires_target_admin", "warning", "Only the target department's admin or Leadership may decide a grant."));

    case "jit.revoke":
      if (departmentAdmin || isPeopleAuthority(membership)) return allow("jit.revoker", "The target department's admin, HR's admin or Leadership.");
      return deny("jit.requires_target_admin", "warning", "Only the target department's admin, HR's admin or Leadership may revoke a grant.");

    case "placement.set":
      if (!input.subjectMembershipId) return deny("placement.unknown_subject", "warning", "Nobody can say who is being placed.");
      if (input.subjectMembershipId === membership.id) return deny("placement.self_promotion", "critical", "Tried to change their own placement.");
      if (!isPeopleAuthority(membership)) {
        return own ? deny("placement.not_authorized", "warning", "Only the HR department's admin or Leadership may place people.") : crossDepartment();
      }
      if (input.intoLeadership && !leadership) return deny("placement.leadership_only", "high", "Only Leadership may bring someone into Leadership.");
      if (!input.hasRecentStepUp) return stepUp();
      return allow("placement.authorized", "HR's admin or Leadership, with a fresh password check.");

    case "exception.manage":
      return leadership ? allow("exception.leadership", "Leadership may ask for an exception.")
        : deny("exception.leadership_only", "warning", "Only Leadership may see or ask for policy exceptions.");

    case "exception.approve":
      if (!leadership) return deny("exception.leadership_only", "warning", "Only Leadership may approve policy exceptions.");
      return ownRequest() ?? (input.hasRecentStepUp
        ? allow("exception.second_leader", "A second member of Leadership, with a fresh password check.") : stepUp());

    case "soc.respond":
    case "soc.triage":
      if (!leadership && !(membership.department === "it" && membership.workspaceTier === "dept_admin") && !input.isAuditor) {
        return deny("soc.not_responder", "warning", "Only Leadership, the IT department's admin and Auditors work on incidents.");
      }
      if (action === "soc.triage" && input.causedByUserId === actor.userId) {
        return deny("soc.own_incident", "critical", "Tried to work on an incident they caused themselves.");
      }
      return allow("soc.responder", "Leadership, IT's admin or an Auditor.");

    case "hr.offboard":
      if (!isPeopleAuthority(membership)) {
        return own ? deny("offboard.not_authorized", "warning", "Only the HR department's admin or Leadership may offboard.") : crossDepartment();
      }
      if (!input.hasRecentStepUp) return stepUp();
      return allow("offboard.authorized", "HR's admin or Leadership, with a fresh password check.");

    // High for everyone else, whatever their department: a changed name or face is how one person passes for another.
    case "identity.update":
      if (!isPeopleAuthority(membership)) {
        return deny("identity.not_authorized", "high", `${membership.department} ${membership.workspaceTier} tried to change a corporate name or photo.`);
      }
      if (input.subjectInLeadership && !leadership && input.subjectMembershipId !== membership.id) {
        return deny("identity.leadership_only", "high", "HR tried to change the name or photo of an Owner or a member of Leadership.");
      }
      return allow("identity.people_authority", "HR's admin or Leadership governs names and photos.");

    case "decisions.read":
      if (leadership || membership.workspaceTier === "dept_admin") return allow("decisions.admin", "May see the decision ledger.");
      return deny("decisions.requires_dept_admin", "warning", "Only department admins and Leadership may see the decision ledger.");

    case "breach.simulate":
      return allow("simulation.member", "Every active member may rehearse a breach.");

    default:
      return deny("action.unknown", "warning", "No policy covers this action.");
  }
}
