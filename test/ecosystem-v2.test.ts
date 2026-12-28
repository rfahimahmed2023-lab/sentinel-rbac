/** Heimdall v2, pass 1B: the workspace routes, just-in-time access, the SOC and the public sandbox. */
import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { evaluate, type PolicyInput } from "../src/control-plane/pdp.js";
import { withContext } from "../src/db/client.js";
import { departmentRecords, securityIncidents } from "../src/db/schema/index.js";
import { expireGrants } from "../src/jobs.js";
import { app, Browser, buildApp, events, join, ORIGIN, randomIp } from "./auth-helpers.js";
import { closeAll, db, errorCode, owner, RLS_OR_PRIVILEGE } from "./helpers.js";
import { as, chainOf, incidents, ledger, type Person, place, records, SILOS, type Tier, visibleSilos, workforce } from "./workforce.js";

afterAll(closeAll);

const V2 = "/api/v2";
const JIT = `${V2}/jit/requests`;
const APPROVALS = `${V2}/ems/approvals`;
const WORK = `${V2}/ems/work-items`;
const EXCEPTIONS = `${V2}/ems/policy-exceptions`;
const INCIDENTS = `${V2}/soc/incidents`;
const placement = (id: string) => `${V2}/ems/members/${id}/placement`;
const forbidden = { status: 403, body: { error: { code: "forbidden" } } };
const missing = { status: 404, body: { error: { code: "not_found" } } };

const lastRule = async (organizationId: string, by: Person) => (await ledger(organizationId, by.userId)).at(-1)?.rule_id;
/** The newest event, and proof that the chain it sits in is whole. */
async function audited(organizationId: string, action: string) {
  expect(await chainOf(organizationId)).toMatchObject({ valid: true });
  return (await events(organizationId, action)).at(-1);
}

// ------------------------------------------------------------------ The new rules

describe("the decision point, on the workspace actions", () => {
  const ask = (action: PolicyInput["action"], department: "hr" | "finance" | "it", workspaceTier: Tier, more: Partial<PolicyInput> = {}) => evaluate({
    actor: { userId: "u", tokenVersion: 1 },
    membership: { id: "me", status: "active", offboardedAt: null, tokenVersion: 1, department, workspaceTier },
    liveSessionValid: true, targetDepartment: "finance", action, activeJitGrant: false, hasRecentStepUp: true, ...more,
  });
  const who = [["finance", "member"], ["finance", "admin"], ["finance", "dept_admin"], ["hr", "dept_admin"], ["it", "dept_admin"], ["hr", "leadership"]] as const;
  /** Written out by hand: who may, in the order above, when finance is the target. */
  const MATRIX: [PolicyInput["action"], Partial<PolicyInput>, boolean[]][] = [
    ["workspace.use", {}, [true, true, true, true, true, true]],
    ["work.write", {}, [true, true, true, false, false, true]],
    ["records.write", {}, [false, false, true, false, false, true]],
    ["records.write", { activeJitGrant: true }, [false, false, true, false, false, true]],
    ["request.decide", { requesterMembershipId: "x" }, [false, true, true, false, false, true]],
    ["request.decide", { requesterMembershipId: "x", amountCents: 50_000 }, [false, true, true, false, false, true]],
    ["request.decide", { requesterMembershipId: "x", amountCents: 50_001 }, [false, false, true, false, false, true]],
    ["request.decide", { requesterMembershipId: "me" }, [false, false, false, false, false, false]],
    ["jit.decide", { requesterMembershipId: "x" }, [false, false, true, false, false, true]],
    ["jit.decide", { requesterMembershipId: "me" }, [false, false, false, false, false, false]],
    ["jit.decide", {}, [false, false, false, false, false, false]],
    ["jit.revoke", {}, [false, false, true, true, false, true]],
    ["placement.set", { targetDepartment: "hr", subjectMembershipId: "x" }, [false, false, false, true, false, true]],
    ["placement.set", { targetDepartment: "hr", subjectMembershipId: "x", intoLeadership: true }, [false, false, false, false, false, true]],
    ["placement.set", { targetDepartment: "hr", subjectMembershipId: "x", hasRecentStepUp: false }, [false, false, false, false, false, false]],
    ["placement.set", { targetDepartment: "hr", subjectMembershipId: "me" }, [false, false, false, false, false, false]],
    ["exception.manage", {}, [false, false, false, false, false, true]],
    ["exception.approve", { requesterMembershipId: "x" }, [false, false, false, false, false, true]],
    ["exception.approve", { requesterMembershipId: "x", hasRecentStepUp: false }, [false, false, false, false, false, false]],
    ["exception.approve", { requesterMembershipId: "me" }, [false, false, false, false, false, false]],
    ["soc.respond", { targetDepartment: null }, [false, false, false, false, true, true]],
    ["soc.respond", { targetDepartment: null, isAuditor: true }, [true, true, true, true, true, true]],
    ["soc.triage", { targetDepartment: null, causedByUserId: "x" }, [false, false, false, false, true, true]],
    ["soc.triage", { targetDepartment: null, causedByUserId: "x", isAuditor: true }, [true, true, true, true, true, true]],
    ["soc.triage", { targetDepartment: null, causedByUserId: "u", isAuditor: true }, [false, false, false, false, false, false]],
  ];
  it.each(MATRIX)("%s with %j", (action, more, expected) => {
    expect(who.map(([department, tier]) => ask(action, department, tier, more).decision === "ALLOW")).toEqual(expected);
  });
});

// ------------------------------------------------------------------ a) Just-in-time access

describe("just-in-time access", () => {
  let c: Awaited<ReturnType<typeof workforce<"member" | "finance" | "hr" | "it">>>;
  beforeAll(async () => {
    c = await workforce({ member: ["engineering", "member"], finance: ["finance", "dept_admin"], hr: ["hr", "dept_admin"], it: ["it", "dept_admin"] });
  });
  const reason = "Reconcile the cloud invoices for December";
  const request = async (by: Person, more = {}) => by.browser.post(JIT, { targetDepartment: "finance", reason, durationMinutes: 60, ...more });
  const decide = (by: Person, id: string, decision = "approve") => by.browser.post(`${JIT}/${id}/decide`, { decision });
  const revoke = (by: Person, id: string) => by.browser.post(`${JIT}/${id}/revoke`);
  const readsFinance = async () => {
    const status = (await c.member.browser.get(records("finance"))).status;
    // The proxy and row security never disagree.
    expect((await visibleSilos(as(c.id, c.member))).includes("finance")).toBe(status === 200);
    return status;
  };

  it("opens Finance to a member for as long as the grant lives, and not a request longer", async () => {
    expect(await readsFinance()).toBe(403);
    const asked = await request(c.member);
    expect(asked).toMatchObject({ status: 201, body: { status: "pending", targetDepartment: "finance", durationMinutes: 60, expiresAt: null, approver: null, requester: { membershipId: c.member.membershipId } } });
    expect(await readsFinance()).toBe(403);

    const before = Date.now();
    const approved = await decide(c.finance, asked.body.id);
    expect(approved).toMatchObject({ status: 200, body: { status: "approved", approver: { membershipId: c.finance.membershipId } } });
    expect(Math.abs(Date.parse(approved.body.expiresAt) - before - 60 * 60_000)).toBeLessThan(10_000);
    expect(await readsFinance()).toBe(200);
    expect(await lastRule(c.id, c.member)).toBe("department.jit_grant");
    // Read-only, on both layers.
    expect(await c.member.browser.post(records("finance"), { title: "Planted", data: {} })).toMatchObject(forbidden);
    expect(await lastRule(c.id, c.member)).toBe("records.grant_is_read_only");
    expect(await errorCode(withContext(db, as(c.id, c.member), (tx) =>
      tx.insert(departmentRecords).values({ organizationId: c.id, department: "finance", title: "x" })))).toBe(RLS_OR_PRIVILEGE);

    expect(await revoke(c.finance, asked.body.id)).toMatchObject({ status: 200, body: { status: "revoked" } });
    expect(await readsFinance()).toBe(403);
    expect(await audited(c.id, "jit.requested")).toMatchObject({ actor_user_id: c.member.userId, target_id: asked.body.id });
    expect(await audited(c.id, "jit.approved")).toMatchObject({ actor_user_id: c.finance.userId, severity: "warning", target_id: asked.body.id });
    expect(await audited(c.id, "jit.revoked")).toMatchObject({ actor_user_id: c.finance.userId, target_id: asked.body.id });
  });

  it("closes by the clock, before the sweep has run, and the sweep writes it down once", async () => {
    const { body: { id } } = await request(c.member);
    await decide(c.finance, id);
    expect(await readsFinance()).toBe(200);
    await expireGrants(db);
    expect(await readsFinance()).toBe(200); // Not yet due.

    await owner.query("update jit_access_requests set decided_at = now() - interval '60 minutes' where id = $1", [id]);
    expect(await readsFinance()).toBe(403);
    const seen = async () => (await c.member.browser.get(JIT)).body.requests.find((r: { id: string }) => r.id === id).status;
    expect(await seen()).toBe("expired");
    expect(await events(c.id, "jit.expired")).toEqual([]);
    expect(await expireGrants(db)).toBeGreaterThanOrEqual(1);
    expect(await expireGrants(db)).toBe(0);
    expect((await owner.query("select status from jit_access_requests where id = $1", [id])).rows).toEqual([{ status: "expired" }]);
    expect(await events(c.id, "jit.expired")).toEqual([expect.objectContaining({ actor_type: "system", target_id: id, changes: { requester: c.member.membershipId, target_department: "finance", duration_minutes: 60 } })]);
    expect(await audited(c.id, "jit.expired")).toBeDefined();
    expect(await seen()).toBe("expired");
    expect(await revoke(c.finance, id)).toMatchObject({ status: 409, body: { error: { code: "not_active" } } });
  });

  it("cannot be approved by the person who asked, whatever they have become since", async () => {
    const { body: { id } } = await request(c.member);
    const before = (await incidents(c.id)).length;
    expect(await decide(c.member, id)).toMatchObject(forbidden);
    await place(c.member.membershipId, "finance", "dept_admin");
    expect(await decide(c.member, id)).toMatchObject(forbidden);
    await place(c.member.membershipId, "engineering", "member");
    const raised = (await incidents(c.id)).slice(before);
    expect(raised.map((i) => [i.rule_id, i.severity])).toEqual([["approval.self_approval", "critical"], ["approval.self_approval", "critical"]]);
    expect(await decide(c.finance, id, "reject")).toMatchObject({ status: 200, body: { status: "rejected", expiresAt: null } });
    expect(await readsFinance()).toBe(403);
    expect(await decide(c.boss, id)).toMatchObject({ status: 409, body: { error: { code: "already_decided" } } });
  });

  it("is decided by the target department only, and revoked by it, by HR or by Leadership", async () => {
    const open = async () => { const { body: { id } } = await request(c.member); await decide(c.boss, id); return id as string; };
    const { body: { id: pending } } = await request(c.member);
    expect(await decide(c.it, pending)).toMatchObject(missing); // Not theirs to know about.
    expect(await decide(c.hr, pending)).toMatchObject(forbidden);
    await decide(c.boss, pending, "reject");
    for (const by of [c.finance, c.hr, c.boss]) {
      const id = await open();
      expect(await readsFinance()).toBe(200);
      expect(await revoke(c.member, id)).toMatchObject(forbidden);
      expect(await revoke(c.it, id)).toMatchObject(missing);
      expect((await revoke(by, id)).status).toBe(200);
      expect(await readsFinance()).toBe(403);
    }
  });

  it("shows people their own requests, the target's admin the department's, and Leadership all", async () => {
    await request(c.it, { targetDepartment: "hr" });
    const seen = async (by: Person) => new Set((await by.browser.get(JIT)).body.requests.map((r: { targetDepartment: string }) => r.targetDepartment));
    expect(await seen(c.member)).toEqual(new Set(["finance"]));
    expect(await seen(c.finance)).toEqual(new Set(["finance"]));
    expect(await seen(c.it)).toEqual(new Set(["hr"]));
    expect(await seen(c.boss)).toEqual(new Set(["finance", "hr"]));
    expect((await c.boss.browser.get(`${JIT}?status=rejected`)).body.requests.every((r: { status: string }) => r.status === "rejected")).toBe(true);
  });

  it("refuses a request that is too long, too short, unexplained, pointless or already waiting", async () => {
    for (const more of [{ durationMinutes: 14 }, { durationMinutes: 2881 }, { durationMinutes: 60.5 }, { reason: "please" }, { targetDepartment: "marketing" }, { requesterMembershipId: c.boss.membershipId }, { status: "approved" }]) {
      expect([more, (await request(c.member, more)).status]).toEqual([more, 400]);
    }
    expect(await request(c.finance)).toMatchObject({ status: 409, body: { error: { code: "access_not_needed" } } });
    expect(await request(c.boss)).toMatchObject({ status: 409, body: { error: { code: "access_not_needed" } } });
    expect((await request(c.member, { durationMinutes: 15 })).status).toBe(201);
    expect(await request(c.member, { durationMinutes: 2880 })).toMatchObject({ status: 409, body: { error: { code: "already_requested" } } });
  });
});

// ------------------------------------------------------------------ b) Approvals

describe("operational approvals", () => {
  let c: Awaited<ReturnType<typeof workforce<"member" | "admin" | "head" | "stranger">>>;
  beforeAll(async () => {
    c = await workforce({ member: ["finance", "member"], admin: ["finance", "admin"], head: ["finance", "dept_admin"], stranger: ["it", "admin"] });
  });
  const timecard = { kind: "timecard", details: { periodStart: "2026-12-14", periodEnd: "2026-12-20", hours: 38.5 } };
  const expense = (amountCents: number) => ({ kind: "expense", amountCents, details: { purpose: "Train to the client" } });
  const submit = async (by: Person, request: object) => (await by.browser.post(APPROVALS, request)).body.id as string;
  const decide = (by: Person, id: string, decision = "approve") => by.browser.post(`${APPROVALS}/${id}/decide`, { decision });

  it("go from a member to an Admin, never back to the member, and into the audit log", async () => {
    const made = await c.member.browser.post(APPROVALS, timecard);
    expect(made).toMatchObject({ status: 201, body: { ...timecard, status: "pending", department: "finance", amountCents: null, approver: null, requester: { membershipId: c.member.membershipId } } });
    const { id } = made.body;
    expect(await decide(c.member, id)).toMatchObject(forbidden);
    expect(await lastRule(c.id, c.member)).toBe("approval.self_approval");
    expect((await incidents(c.id)).at(-1)).toMatchObject({ rule_id: "approval.self_approval", severity: "critical" });

    expect(await decide(c.admin, id)).toMatchObject({ status: 200, body: { status: "approved", approver: { membershipId: c.admin.membershipId }, decidedAt: expect.any(String) } });
    expect(await audited(c.id, "approvals.requested")).toMatchObject({ actor_user_id: c.member.userId, target_id: id });
    expect(await audited(c.id, "approvals.approved")).toMatchObject({ actor_user_id: c.admin.userId, target_id: id, changes: { kind: "timecard" } });
    expect(await decide(c.head, id, "reject")).toMatchObject({ status: 409, body: { error: { code: "already_decided" } } });
  });

  it("stop an Admin at the expense limit, and an Admin's or a department admin's own request needs somebody else", async () => {
    const [small, large] = [await submit(c.member, expense(50_000)), await submit(c.member, expense(50_001))];
    expect((await decide(c.admin, small)).status).toBe(200);
    expect(await decide(c.admin, large)).toMatchObject(forbidden);
    expect(await lastRule(c.id, c.admin)).toBe("approval.over_admin_limit");
    expect((await decide(c.head, large)).status).toBe(200);
    for (const [by, other] of [[c.admin, c.head], [c.head, c.boss]] as const) {
      const own = await submit(by, expense(100));
      expect(await decide(by, own)).toMatchObject(forbidden);
      expect((await decide(other, own, "reject")).body.status).toBe("rejected");
    }
  });

  it("are invisible to other departments and to colleagues", async () => {
    const colleague = { ...(await join(c.boss.browser, "member")), department: "finance", tier: "member" } as Person;
    await place(colleague.membershipId, "finance", "member");
    const id = await submit(c.member, { kind: "project_access", details: { project: "Ledger migration", reason: "On the team from January" } });
    for (const by of [c.stranger, colleague]) {
      expect((await by.browser.get(APPROVALS)).body.approvals).toEqual([]);
      expect(await decide(by, id)).toMatchObject(missing);
    }
    expect((await c.member.browser.get(`${APPROVALS}?status=pending`)).body.approvals.map((a: { id: string }) => a.id)).toEqual([id]);
    expect((await c.boss.browser.get(`${APPROVALS}?kind=project_access`)).body.approvals).toHaveLength(1);
  });

  it("are decided once, by whoever comes first", async () => {
    const id = await submit(c.member, timecard);
    const answers = await Promise.all([decide(c.admin, id), decide(c.head, id, "reject"), decide(c.boss, id)]);
    expect(answers.map((a) => a.status).sort()).toEqual([200, 409, 409]);
  });

  it("refuse anything that is not one of the three kinds, spelled exactly", async () => {
    for (const bad of [
      {}, { kind: "bonus", details: {} }, { ...timecard, amountCents: 5 }, { kind: "expense", details: { purpose: "x" } }, expense(0), expense(-5), expense(1.5), expense(2 ** 31),
      { ...timecard, department: "hr" }, { ...timecard, approverMembershipId: c.head.membershipId }, { ...timecard, status: "approved" },
      { kind: "timecard", details: { ...timecard.details, hours: 400 } }, { kind: "timecard", details: { ...timecard.details, periodEnd: "2026-12-01" } },
      { kind: "expense", amountCents: 5, details: { purpose: "a\u0000b" } },
    ]) expect([bad, (await c.member.browser.post(APPROVALS, bad)).status]).toEqual([bad, 400]);
  });
});

// ------------------------------------------------------------------ c) Policy exceptions

describe("policy exceptions", () => {
  it("need two different members of Leadership, the password again, and leave two records", async () => {
    const c = await workforce({ second: ["finance", "leadership"], head: ["hr", "dept_admin"] });
    const expiresAt = new Date(Date.now() + 7 * 24 * 3600_000).toISOString();
    const wanted = { ruleId: "department.cross_department", targetDepartment: "finance", justification: "External audit reads the ledger this week", expiresAt };
    expect(await c.head.browser.post(EXCEPTIONS, wanted)).toMatchObject(forbidden);
    expect(await c.head.browser.get(EXCEPTIONS)).toMatchObject(forbidden);
    const made = await c.boss.browser.post(EXCEPTIONS, wanted);
    expect(made).toMatchObject({ status: 201, body: { ...wanted, status: "pending", requester: { membershipId: c.boss.membershipId }, approver: null } });
    const approve = (by: Person) => by.browser.post(`${EXCEPTIONS}/${made.body.id}/approve`);

    await c.head.browser.stepUp();
    expect(await approve(c.head)).toMatchObject(forbidden);
    expect(await approve(c.boss)).toMatchObject(forbidden); // Has stepped up, but asked for it.
    expect(await lastRule(c.id, c.boss)).toBe("approval.self_approval");
    expect(await approve(c.second)).toMatchObject({ status: 403, body: { error: { code: "step_up_required" } } });
    await c.second.browser.stepUp();
    expect(await approve(c.second)).toMatchObject({ status: 200, body: { status: "approved", approver: { membershipId: c.second.membershipId }, auditEventId: expect.any(String), policyDecisionId: expect.any(String) } });

    const { rows: [proof] } = await owner.query(
      `select e.action, e.actor_user_id as audited, e.severity, d.decision, d.rule_id, d.actor_user_id as decided from policy_exceptions x
       join audit_events e on e.id = x.audit_event_id join policy_decisions d on d.id = x.policy_decision_id where x.id = $1`, [made.body.id]);
    expect(proof).toEqual({ action: "policy.exception_approved", severity: "critical", audited: c.second.userId, decision: "ALLOW", rule_id: "exception.second_leader", decided: c.second.userId });
    expect(await audited(c.id, "policy.exception_requested")).toMatchObject({ actor_user_id: c.boss.userId });
    expect(await approve(c.second)).toMatchObject({ status: 409, body: { error: { code: "not_pending" } } });
    // A refused second approval left no second record.
    expect(await events(c.id, "policy.exception_approved")).toHaveLength(1);
    for (const bad of [{ expiresAt: new Date(Date.now() - 1000).toISOString() }, { ruleId: "x y" }, { justification: "because" }, { status: "approved" }]) {
      expect([bad, (await c.boss.browser.post(EXCEPTIONS, { ...wanted, ...bad })).status]).toEqual([bad, 400]);
    }
  });
});

// ------------------------------------------------------------------ d) The SOC

describe("the incident command center", () => {
  let c: Awaited<ReturnType<typeof workforce<"thief" | "it" | "itAdmin" | "hr">>>;
  let auditor: Person;
  beforeAll(async () => {
    c = await workforce({ thief: ["finance", "dept_admin"], it: ["it", "dept_admin"], itAdmin: ["it", "admin"], hr: ["hr", "dept_admin"] });
    auditor = { ...(await join(c.boss.browser, "auditor")), department: "engineering", tier: "member" };
  });
  const raise = async () => {
    await c.thief.browser.get(records("hr"));
    return (await c.boss.browser.get(`${INCIDENTS}?limit=1`)).body.incidents[0];
  };
  const move = (by: Person, id: string, status: string, resolutionNote?: string) =>
    by.browser.send("PATCH", `${INCIDENTS}/${id}`, { status, ...(resolutionNote && { resolutionNote }) });

  it("carries an incident from open to resolved, one audited step at a time", async () => {
    const incident = await raise();
    const { rows: [event] } = await owner.query("select id, sequence::int, encode(hash, 'hex') as hash, encode(previous_hash, 'hex') as previous from audit_events where organization_id = $1 and action = 'access.denied' order by sequence desc limit 1", [c.id]);
    expect(incident).toMatchObject({
      status: "open", severity: "high", resolutionNote: null, resolvedAt: null, evidenceHash: event.hash, evidenceIntact: true,
      auditEvent: { id: event.id, sequence: event.sequence, hash: event.hash, previousHash: event.previous, action: "access.denied" },
      policyDecision: { decision: "DENY", ruleId: "department.cross_department", actorUserId: c.thief.userId, actorDepartment: "finance", targetDepartment: "hr", resourcePath: records("hr") },
    });
    const { id } = incident;
    expect(await move(c.it, id, "investigating")).toMatchObject({ status: 200, body: { id, status: "investigating" } });
    for (const skipped of ["investigating", "resolved"]) {
      expect(await move(c.boss, id, skipped, "A long enough note")).toMatchObject({ status: 409, body: { error: { code: "invalid_transition" } } });
    }
    expect((await move(auditor, id, "contained")).body.status).toBe("contained");
    expect(await move(c.boss, id, "resolved")).toMatchObject({ status: 400 });
    expect((await move(c.boss, id, "resolved", "Curiosity, not theft. Spoke with them.")).body).toMatchObject({ status: "resolved", resolutionNote: "Curiosity, not theft. Spoke with them.", resolvedAt: expect.any(String) });
    expect((await move(c.boss, id, "open")).status).toBe(400);

    const trail = await events(c.id, "soc.incident_updated");
    expect(trail.map((e) => [e.actor_user_id, e.target_id, e.changes.from, e.changes.to])).toEqual([
      [c.it.userId, id, "open", "investigating"], [auditor.userId, id, "investigating", "contained"], [c.boss.userId, id, "contained", "resolved"],
    ]);
    expect(await chainOf(c.id)).toMatchObject({ valid: true });
  });

  it("is never worked on by the person who caused it, whatever their rank", async () => {
    const { body: { id: request } } = await c.boss.browser.post(APPROVALS, { kind: "expense", amountCents: 100, details: { purpose: "Taxi" } });
    for (const [by, breach] of [
      [c.it, () => c.it.browser.get(records("hr"))], [auditor, () => auditor.browser.get(records("hr"))],
      [c.boss, () => c.boss.browser.post(`${APPROVALS}/${request}/decide`, { decision: "approve" })],
    ] as const) {
      expect((await breach()).status).toBe(403);
      const { id, policyDecision } = (await by.browser.get(`${INCIDENTS}?limit=1`)).body.incidents[0]; // They may see it.
      expect(policyDecision.actorUserId).toBe(by.userId);
      expect(await move(by, id, "investigating")).toMatchObject(forbidden);
      expect(await lastRule(c.id, by)).toBe("soc.own_incident");
      expect((await incidents(c.id)).at(-1)).toMatchObject({ rule_id: "soc.own_incident", severity: "critical" });
      const other = by === auditor ? c.boss : auditor;
      expect((await move(other, id, "investigating")).body.status).toBe("investigating");
      expect(await move(by, id, "contained")).toMatchObject(forbidden);
    }
  });

  it("belongs to Leadership, IT's admin and Auditors, on both layers", async () => {
    const { id } = await raise();
    for (const by of [c.boss, c.it, auditor]) {
      const { status, body } = await by.browser.get(INCIDENTS);
      expect([status, body.incidents[0].id, body.incidents[0].policyDecision.ruleId]).toEqual([200, id, "department.cross_department"]);
      expect((await by.browser.get(`${V2}/soc/posture`)).status).toBe(200);
    }
    for (const by of [c.thief, c.itAdmin, c.hr]) {
      expect(await by.browser.get(INCIDENTS)).toMatchObject(forbidden);
      expect(await by.browser.get(`${V2}/soc/posture`)).toMatchObject(forbidden);
      expect(await move(by, id, "investigating")).toMatchObject(forbidden);
      expect(await withContext(db, as(c.id, by), (tx) => tx.select().from(securityIncidents))).toEqual([]);
      expect(await errorCode(withContext(db, as(c.id, by), (tx) => tx.execute("select app.soc_posture()")))).toBe(RLS_OR_PRIVILEGE);
    }
  });

  it("filters, keeps companies apart, and notices when the evidence was rewritten", async () => {
    const { id } = await raise();
    const list = async (query: string) => (await c.it.browser.get(`${INCIDENTS}?${query}`)).body.incidents as { status: string; severity: string; id: string; evidenceIntact: boolean }[];
    expect((await list("status=resolved")).every((i) => i.status === "resolved")).toBe(true);
    expect((await list("severity=high")).length).toBeGreaterThan(0);
    expect((await list("severity=critical")).every((i) => i.severity === "critical")).toBe(true);
    expect((await c.it.browser.get(`${INCIDENTS}?status=closed`)).status).toBe(400);
    const other = await workforce({});
    expect((await other.boss.browser.get(INCIDENTS)).body.incidents).toEqual([]);
    expect(await move(other.boss, id, "investigating")).toMatchObject(missing);

    const client = await owner.connect();
    try {
      await client.query("begin");
      await client.query("alter table audit_events disable trigger audit_events_append_only");
      await client.query("update audit_events set changes = '{}' where id = (select audit_event_id from security_incidents where id = $1)", [id]);
      await client.query("alter table audit_events enable trigger audit_events_append_only");
      await client.query("commit");
    } finally { client.release(); }
    expect((await list("limit=1"))[0]).toMatchObject({ id, evidenceIntact: false });
  });

  it("counts what is really there", async () => {
    const d = await workforce({ member: ["engineering", "member"], finance: ["finance", "dept_admin"] });
    const posture = async () => (await d.boss.browser.get(`${V2}/soc/posture`)).body;
    expect(await posture()).toMatchObject({ activeDeskSessions: 0, activeJitGrants: 0, incidents: { open: 0, investigating: 0, contained: 0, resolved: 0 }, decisions24h: { deny: 0 }, chain: { headVerified: true, lastFullCheck: null } });
    await d.member.browser.post(`${V2}/ems/desk/clock-in`);
    const { body: { id } } = await d.member.browser.post(JIT, { targetDepartment: "finance", reason: "Reconcile the invoices", durationMinutes: 15 });
    await d.finance.browser.post(`${JIT}/${id}/decide`, { decision: "approve" });
    await d.member.browser.get(records("hr"));
    await d.member.browser.post(`${V2}/control-plane/simulate`, { scenario: "self_approval" }); // A rehearsal, so not counted.
    await d.boss.browser.post(`/orgs/${d.id}/audit-events/verify`);
    const now = await posture();
    expect(now).toMatchObject({ activeDeskSessions: 1, activeJitGrants: 1, incidents: { open: 1 }, decisions24h: { deny: 1 }, chain: { headVerified: true, lastFullCheck: { valid: true } } });
    expect(now.decisions24h.allow).toBe((await ledger(d.id)).filter((x) => x.decision === "ALLOW").length);
    expect(now.decisions24h.p95LatencyUs).toBeGreaterThanOrEqual(now.decisions24h.p50LatencyUs);
    expect(now.chain.sequence).toBe((await chainOf(d.id) as { verifiedCount: number }).verifiedCount);
  });
});

// ------------------------------------------------------------------ e) The public sandbox

describe("the public breach sandbox", () => {
  const BREACH = `${V2}/public/breach-demo`;
  const attack = async (scenario: unknown, target = app, ip = randomIp()) => {
    const response = await target.request(BREACH, { method: "POST", headers: { origin: ORIGIN, "content-type": "application/json", "x-test-ip": ip }, body: JSON.stringify({ scenario }) });
    return { status: response.status, body: await response.json() as Record<string, unknown> & { chainDiff?: Record<string, unknown> } };
  };
  /** Every row of every table, and the write counter of the database itself. */
  const everything = async () => {
    const { rows } = await owner.query("select relname from pg_class where relkind = 'r' and relnamespace = 'public'::regnamespace order by 1");
    const counts: Record<string, string> = {};
    for (const { relname } of rows) counts[relname] = (await owner.query(`select count(*) || ':' || coalesce(md5(string_agg(t::text, '|' order by t::text)), '') as n from "${relname}" t`)).rows[0].n;
    return counts;
  };

  it.each([
    ["offboard_jwt_replay", "session.offboarded_replay", "critical", 401], ["hr_read_finance", "department.cross_department", "high", 403],
    ["jit_self_approve", "approval.self_approval", "critical", 403], ["audit_row_tamper", "audit.chain_broken", "critical", 409],
  ])("%s is refused by the real engine, and nothing is written", async (scenario, ruleId, severity, httpStatus) => {
    const before = await everything();
    const { status, body } = await attack(scenario);
    expect([status, body]).toEqual([200, expect.objectContaining({ scenario, decision: "DENY", ruleId, severity, httpStatus, reason: expect.any(String), latencyUs: expect.any(Number) })]);
    expect("chainDiff" in body).toBe(scenario === "audit_row_tamper");
    expect(await everything()).toEqual(before);
  });

  it("shows a hash that the real chain function gives for exactly that forgery", async () => {
    const { chainDiff } = (await attack("audit_row_tamper")).body;
    expect(chainDiff).toMatchObject({ sequence: 41, tamperedField: "changes.roles.to", originalValue: "Admin", tamperedValue: "Member" });
    const { rows: [real] } = await owner.query(
      `select encode(app.audit_event_hash(e), 'hex') as original, encode(app.audit_event_hash(jsonb_populate_record(e, '{"changes": {"roles": {"from": "Member", "to": "Member"}}}')), 'hex') as forged
       from jsonb_populate_record(null::audit_events, $1) e`, [{
        sequence: 41, id: "01900000-0000-7000-8000-000000000041", organization_id: "01900000-0000-7000-8000-000000000001", created_at: "2026-01-15T09:30:00Z",
        actor_type: "user", actor_user_id: "01900000-0000-7000-8000-000000000002", action: "members.roles_changed", outcome: "success", severity: "warning",
        target_type: "membership", target_id: "01900000-0000-7000-8000-000000000003", changes: { roles: { from: "Member", to: "Admin" } },
        previous_hash: `\\x${(await import("node:crypto")).createHash("sha256").update("event 40").digest("hex")}`,
      }]);
    expect(chainDiff).toMatchObject({ expectedHash: real.original, actualHash: real.forged, nextEventPreviousHash: real.original });
    expect(real.original).not.toBe(real.forged);
  });

  it("takes nothing but a scenario name, answers no other method, and limits each address without touching the database", async () => {
    for (const bad of ["drop_tables", "", null, 7, "__proto__", "constructor"]) expect([bad, (await attack(bad)).status]).toEqual([bad, 400]);
    expect((await app.request(BREACH, { headers: { "x-test-ip": randomIp() } })).status).toBe(404);
    expect((await app.request(BREACH, { method: "POST", headers: { "x-test-ip": randomIp(), origin: "https://evil.example" } })).status).toBe(403);
    const [own, ip] = [buildApp(0), "198.51.100.23"];
    const before = await everything();
    const statuses = [];
    for (let i = 0; i < 22; i++) statuses.push((await attack("hr_read_finance", own, ip)).status);
    expect([statuses.filter((s) => s === 200).length, statuses.at(-1)]).toEqual([20, 429]);
    expect((await attack("hr_read_finance", own, "198.51.100.24")).status).toBe(200);
    // One IPv6 customer has a whole /64.
    for (let i = 0; i < 20; i++) await attack("hr_read_finance", own, `2001:db8:1:2:3:4:5:${i}`);
    expect((await attack("hr_read_finance", own, "2001:db8:1:2:ffff:4:5:6")).status).toBe(429);
    expect(await everything()).toEqual(before);
  });
});

// ------------------------------------------------------------------ The rest of the workspace

describe("placing people", () => {
  let c: Awaited<ReturnType<typeof workforce<"hr" | "hrAdmin" | "finance" | "target" | "chief">>>;
  beforeAll(async () => {
    c = await workforce({ hr: ["hr", "dept_admin"], hrAdmin: ["hr", "admin"], finance: ["finance", "dept_admin"], target: ["engineering", "member"], chief: ["it", "leadership"] });
    for (const { browser } of [c.hrAdmin, c.finance, c.target, c.chief]) await browser.stepUp();
  });
  const set = (by: Person, of: Person, department: string, workspaceTier: string) =>
    by.browser.send("PATCH", placement(of.membershipId), { department, workspaceTier });
  const where = async (of: Person) => (await owner.query("select department, workspace_tier from memberships where id = $1", [of.membershipId])).rows[0];

  it("is for HR's admin and Leadership with a fresh password, takes effect at once, and is audited", async () => {
    expect(await set(c.hr, c.target, "it", "admin")).toMatchObject({ status: 403, body: { error: { code: "step_up_required" } } });
    await c.hr.browser.stepUp();
    for (const by of [c.hrAdmin, c.finance]) expect(await set(by, c.target, "it", "admin")).toMatchObject(forbidden);
    expect((await c.target.browser.get(records("it"))).status).toBe(403);
    expect(await set(c.hr, c.target, "it", "admin")).toMatchObject({ status: 200, body: { membershipId: c.target.membershipId, department: "it", workspaceTier: "admin" } });
    expect((await c.target.browser.get(records("it"))).status).toBe(200); // With the token they had.
    expect(await audited(c.id, "members.placed")).toMatchObject({ actor_user_id: c.hr.userId, severity: "warning", target_id: c.target.membershipId, changes: { department: { from: "engineering", to: "it" }, workspace_tier: { from: "member", to: "admin" } } });
  });

  it("never raises oneself, never lets HR make or move Leadership", async () => {
    const before = (await incidents(c.id)).length;
    for (const by of [c.target, c.hr, c.chief]) expect(await set(by, { ...by, membershipId: by.membershipId.toUpperCase() }, "executive", "leadership")).toMatchObject(forbidden);
    expect(await set(c.hr, c.target, "it", "leadership")).toMatchObject(forbidden);
    expect((await incidents(c.id)).slice(before).map((i) => i.rule_id)).toEqual([...Array(3).fill("placement.self_promotion"), "placement.leadership_only"]);
    for (const of of [c.chief, c.boss]) expect(await set(c.hr, of, "engineering", "member")).toMatchObject(forbidden);
    // An Owner outranks HR also after Leadership has placed them lower.
    expect((await set(c.chief, c.boss, "engineering", "member")).status).toBe(200);
    expect(await set(c.hr, c.boss, "it", "member")).toMatchObject(forbidden);
    expect(await where(c.hr)).toEqual({ department: "hr", workspace_tier: "dept_admin" });
    expect((await set(c.chief, c.target, "finance", "leadership")).status).toBe(200);
    for (const id of [randomUUID(), "x"]) expect((await c.chief.browser.send("PATCH", placement(id), { department: "it", workspaceTier: "member" })).status).toBe(404);
    for (const bad of [{}, { department: "it" }, { department: "it", workspaceTier: "owner" }, { department: "it", workspaceTier: "member", tokenVersion: 1 }]) {
      expect((await c.chief.browser.send("PATCH", placement(c.finance.membershipId), bad)).status).toBe(400);
    }
  });

  it("is what the directory shows", async () => {
    const { members } = (await c.finance.browser.get(`${V2}/ems/members`)).body;
    expect(members).toHaveLength(6);
    expect(members.find((m: { isMe: boolean }) => m.isMe)).toMatchObject({ membershipId: c.finance.membershipId, department: "finance", workspaceTier: "dept_admin", status: "active" });
    const first = (await c.finance.browser.get(`${V2}/ems/members?limit=4`)).body;
    const rest = (await c.finance.browser.get(`${V2}/ems/members?limit=4&after=${first.next}`)).body;
    expect([...first.members, ...rest.members]).toEqual(members);
    expect(rest.next).toBeNull();
  });
});

describe("the desk, the work and the records", () => {
  let c: Awaited<ReturnType<typeof workforce<"clerk" | "mate" | "head" | "it">>>;
  beforeAll(async () => { c = await workforce({ clerk: ["finance", "member"], mate: ["finance", "member"], head: ["finance", "dept_admin"], it: ["it", "dept_admin"] }); });

  it("clocks in once and out once", async () => {
    const desk = (action: string) => c.clerk.browser.post(`${V2}/ems/desk/${action}`);
    const status = async () => (await c.clerk.browser.get(`${V2}/ems/desk/status`)).body;
    expect(await desk("clock-out")).toMatchObject({ status: 409, body: { error: { code: "not_clocked_in" } } });
    const both = await Promise.all([desk("clock-in"), desk("clock-in")]);
    expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await status()).toMatchObject({ clockedIn: true, current: { clockedOutAt: null } });
    const { rows } = await owner.query("select d.session_id, s.user_id from desk_sessions d join sessions s on s.id = d.session_id where membership_id = $1", [c.clerk.membershipId]);
    expect(rows).toEqual([{ session_id: expect.any(String), user_id: c.clerk.userId }]);
    expect((await c.mate.browser.get(`${V2}/ems/desk/status`)).body).toEqual({ clockedIn: false, current: null, recent: [] });
    expect(await desk("clock-out")).toMatchObject({ status: 200, body: { clockedOutAt: expect.any(String) } });
    expect(await status()).toMatchObject({ clockedIn: false, current: null, recent: [expect.any(Object)] });
    expect(await audited(c.id, "desk.clocked_out")).toMatchObject({ actor_user_id: c.clerk.userId });
    expect(await events(c.id, "desk.clocked_in")).toHaveLength(1);
  });

  it("keeps work inside the department, and personal work to one person", async () => {
    const add = (by: Person, item: object) => by.browser.post(WORK, item);
    const team = await add(c.clerk, { title: "Close the quarter", description: "Two\nlines", assigneeMembershipId: c.mate.membershipId });
    expect(team).toMatchObject({ status: 201, body: { title: "Close the quarter", scope: "team", department: "finance", status: "todo", assignee: { membershipId: c.mate.membershipId }, createdBy: { membershipId: c.clerk.membershipId } } });
    const own = await add(c.clerk, { title: "Ask for a raise", scope: "personal" });
    expect(own.body).toMatchObject({ scope: "personal", assignee: { membershipId: c.clerk.membershipId } });
    const titles = async (by: Person) => (await by.browser.get(WORK)).body.workItems.map((w: { title: string }) => w.title).sort();
    expect([await titles(c.clerk), await titles(c.mate), await titles(c.head), await titles(c.it), await titles(c.boss)])
      .toEqual([["Ask for a raise", "Close the quarter"], ["Close the quarter"], ["Close the quarter"], [], ["Close the quarter"]]);

    const change = (by: Person, id: string, set: object) => by.browser.send("PATCH", `${WORK}/${id}`, set);
    expect(await change(c.mate, team.body.id, { status: "in_progress" })).toMatchObject({ status: 200, body: { status: "in_progress", title: "Close the quarter" } });
    expect(await change(c.it, team.body.id, { status: "done" })).toMatchObject(missing);
    for (const by of [c.head, c.boss]) expect(await change(by, own.body.id, { title: "x" })).toMatchObject(missing);
    expect(await add(c.clerk, { title: "Plant", department: "it" })).toMatchObject(forbidden);
    expect(await lastRule(c.id, c.clerk)).toBe("department.cross_department");
    expect((await add(c.boss, { title: "Rotate the keys", department: "it" })).body.department).toBe("it");
    for (const [by, id] of [[c.clerk, c.it.membershipId], [c.clerk, randomUUID()]] as const) {
      expect(await add(by, { title: "x", assigneeMembershipId: id })).toMatchObject({ status: 400, body: { error: { code: "invalid_assignee" } } });
      expect((await change(by, team.body.id, { assigneeMembershipId: id })).status).toBe(400);
    }
    expect((await change(c.clerk, own.body.id, { assigneeMembershipId: c.mate.membershipId })).status).toBe(400);
    // It stays reachable after a move, which must not look like a break-in.
    await place(c.clerk.membershipId, "it", "member");
    expect((await change(c.clerk, own.body.id, { status: "done" })).status).toBe(200);
    await place(c.clerk.membershipId, "finance", "member");
    for (const bad of [{}, { department: "it" }, { scope: "personal" }, { status: "lost" }, { title: "" }]) expect([bad, (await change(c.clerk, team.body.id, bad)).status]).toEqual([bad, 400]);
    expect(await audited(c.id, "work.updated")).toMatchObject({ changes: { fields: ["status"] } });
    expect(JSON.stringify(await events(c.id))).not.toContain("Ask for a raise");
  });

  it("lets only the department's admin and Leadership write its records, on both layers", async () => {
    const add = (by: Person, department: string, record: object = { title: "Payroll run", data: { total: 12, final: true, note: "ok" } }) => by.browser.post(records(department), record);
    const made = await add(c.head, "finance");
    expect(made).toMatchObject({ status: 201, body: { department: "finance", title: "Payroll run", data: { total: 12, final: true, note: "ok" } } });
    expect(await add(c.clerk, "finance")).toMatchObject(forbidden);
    expect(await lastRule(c.id, c.clerk)).toBe("records.requires_dept_admin");
    expect(await errorCode(withContext(db, as(c.id, c.clerk), (tx) => tx.insert(departmentRecords).values({ organizationId: c.id, department: "finance", title: "x" })))).toBe(RLS_OR_PRIVILEGE);
    expect(await add(c.head, "hr")).toMatchObject(forbidden);
    expect((await add(c.boss, "hr")).status).toBe(201);

    const change = (by: Person, department: string, id: string, set: object = { title: "Payroll run 2" }) => by.browser.send("PATCH", `${records(department)}/${id}`, set);
    expect(await change(c.head, "finance", made.body.id)).toMatchObject({ status: 200, body: { title: "Payroll run 2", data: { total: 12 } } });
    expect(await change(c.clerk, "finance", made.body.id)).toMatchObject(forbidden);
    expect(await change(c.it, "it", made.body.id)).toMatchObject(missing); // Finance's record under IT's own address.
    expect(await change(c.boss, "hr", made.body.id)).toMatchObject(missing);
    for (const bad of [{}, { department: "hr" }, { data: { a: { b: 1 } } }, { data: { a: "x\u0000" } }, { data: { a: "\ud800" } }]) expect([bad, (await change(c.head, "finance", made.body.id, bad)).status]).toEqual([bad, 400]);
    const log = await audited(c.id, "records.updated");
    expect(log).toMatchObject({ target_id: made.body.id, changes: { department: "finance", fields: ["title"] } });
    // The console's auditors read the whole log, so it must not carry what the silo holds.
    expect(JSON.stringify(await events(c.id))).not.toContain("Payroll run");
  });
});

// ------------------------------------------------------------------ The whole surface

describe("every v2 route", () => {
  const routes = app.routes.filter((r) => r.method !== "ALL" && r.path.startsWith(V2)).map((r) => ({ method: r.method, path: r.path.replace(":department", "hr").replace(/:\w+/g, randomUUID()) }));

  it("is in the contract, and the contract has no other", async () => {
    const contract = await readFile("docs/V2_API_CONTRACT.md", "utf8");
    const documented = [...contract.matchAll(/^### `(\w+) (\/api\/v2\S*)`/gm)].map(([, method, path]) => `${method} ${path}`);
    expect(documented.sort()).toEqual(app.routes.filter((r) => r.method !== "ALL" && r.path.startsWith(V2)).map((r) => `${r.method} ${r.path}`).sort());
  });

  it("but the sandbox needs a token, and dies with an offboarded one", async () => {
    expect(routes.length).toBe(29);
    const c = await workforce({ victim: ["hr", "leadership"] });
    await c.victim.browser.stepUp();
    await c.boss.browser.post(`${V2}/ems/hr/offboard/${c.victim.membershipId}`);
    const nobody = new Browser();
    for (const { method, path } of routes.filter((r) => !r.path.includes("/public/"))) {
      expect([path, (await nobody.send(method, path)).status]).toEqual([path, 401]);
      expect([path, (await c.victim.browser.send(method, path, method === "GET" ? undefined : {})).status]).toEqual([path, 401]);
    }
  });
});

// ------------------------------------------------------------------ The demo company

describe("the demo seed", () => {
  it("can run twice, and leaves every persona where the contract says", async () => {
    const env = {
      ...process.env, DATABASE_URL: process.env.TEST_APP_URL!, NODE_ENV: "development", APP_ORIGIN: "http://localhost:5173", ANCHOR_STORE: "file",
      ANCHOR_FILE: `/tmp/${randomUUID()}.log`, JWT_SECRET: randomBytes(32).toString("base64"), ANCHOR_SECRET: randomBytes(32).toString("base64"), MAIL_TRANSPORT: "console",
    };
    const seed = () => promisify(execFile)("npx", ["tsx", "src/seed-demo.ts"], { env });
    const content = async () => {
      const { rows: [org] } = await owner.query("select id from organizations where name = 'Bifrost Freight'");
      const count = async (table: string) => (await owner.query(`select count(*)::int as n from ${table} where organization_id = $1`, [org.id])).rows[0].n;
      const { rows: people } = await owner.query("select u.email, m.department || '/' || m.workspace_tier as place from memberships m join users u on u.id = m.user_id where m.organization_id = $1 order by 1", [org.id]);
      return {
        id: org.id as string, people: Object.fromEntries(people.map((p) => [p.email.split("@")[0], p.place])),
        counts: Object.fromEntries(await Promise.all(["work_items", "approval_requests", "department_records", "jit_access_requests", "security_incidents", "policy_exceptions"].map(async (t) => [t, await count(t)]))),
      };
    };
    await seed();
    const first = await content();
    expect(first.people).toMatchObject({
      fahim: "executive/leadership", freya: "executive/leadership", tomas: "engineering/admin", sofia: "hr/dept_admin", marcus: "finance/dept_admin", priya: "it/dept_admin", dev: "engineering/member", demo: "engineering/member",
    });
    for (const n of Object.values(first.counts)) expect(n).toBeGreaterThan(0);
    const { rows: silos } = await owner.query("select distinct department::text as d from department_records where organization_id = $1", [first.id]);
    expect(silos.map((r) => r.d).sort()).toEqual([...SILOS].sort());
    await owner.query("update memberships set department = 'it', workspace_tier = 'member' where id = (select m.id from memberships m join users u on u.id = m.user_id where u.email = 'sofia@heimdall.example')");
    await seed();
    expect(await content()).toEqual(first);
    expect(await chainOf(first.id)).toMatchObject({ valid: true });
  }, 60_000);
});
