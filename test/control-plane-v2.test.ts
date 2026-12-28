/** Heimdall v2: the decision point, the enforcement point, row security between departments, and the HR kill-switch. */
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { signAccessToken, verifyAccessToken } from "../src/auth/access-token.js";
import { evaluate, type PolicyInput } from "../src/control-plane/pdp.js";
import { enter } from "../src/control-plane/pep-proxy.js";
import { verifyAuditChain } from "../src/db/audit.js";
import { type RequestContext, withContext } from "../src/db/client.js";
import {
  approvalRequests, type department, departmentRecords, deskSessions, jitAccessRequests, policyDecisions, policyExceptions,
  securityIncidents, workItems, type workspaceTier,
} from "../src/db/schema/index.js";
import type { CompanyClaims } from "../src/orgs/service.js";
import { Browser, buildApp, events, join, jwtKey, PASSWORD, randomIp, roleId, signUp } from "./auth-helpers.js";
import { CHECK, closeAll, db, errorCode, FOREIGN_KEY, owner, RLS_OR_PRIVILEGE } from "./helpers.js";

afterAll(closeAll);

type Department = (typeof department.enumValues)[number];
type Tier = (typeof workspaceTier.enumValues)[number];
const TIERS: Tier[] = ["member", "admin", "dept_admin", "leadership"];
const SILOS = ["hr", "finance", "it"] as const;

const DECISIONS = "/api/v2/control-plane/decisions";
const SIMULATE = "/api/v2/control-plane/simulate";
const records = (of: string) => `/api/v2/departments/${of}/records`;
const offboard = (membershipId: string) => `/api/v2/ems/hr/offboard/${membershipId}`;

async function place(membershipId: string, department: Department, tier: Tier) {
  await owner.query("update memberships set department = $2, workspace_tier = $3 where id = $1", [membershipId, department, tier]);
}
interface Person { browser: Browser; email: string; userId: string; membershipId: string; department: Department; tier: Tier }

/** A company with one record in each silo. `people` join as plain members of the v1 console, which grants nothing here. */
async function workforce<Name extends string>(people: Record<Name, [Department, Tier]>) {
  const boss = await signUp();
  await boss.browser.stepUp();
  const { rows } = await owner.query("select id from memberships where organization_id = $1", [boss.organizationId]);
  const joined: Record<string, Person> = {
    boss: { ...boss, membershipId: rows[0].id, department: "executive", tier: "leadership" },
  };
  for (const [name, [department, tier]] of Object.entries(people) as [Name, [Department, Tier]][]) {
    const person = await join(boss.browser, "member");
    await place(person.membershipId, department, tier);
    joined[name] = { ...person, department, tier };
  }
  for (const silo of SILOS) {
    await owner.query("insert into department_records (organization_id, department, title) values ($1, $2, $3)",
      [boss.organizationId, silo, `${silo} secret`]);
  }
  return { id: boss.organizationId, ...(joined as Record<Name | "boss", Person>) };
}

/** What the enforcement point tells PostgreSQL about a person. */
const as = (organizationId: string, person: Person): RequestContext =>
  ({ organizationId, userId: person.userId, department: person.department, workspaceTier: person.tier });
const visibleSilos = async (context: RequestContext) =>
  (await withContext(db, context, (tx) => tx.select({ department: departmentRecords.department }).from(departmentRecords)))
    .map((row) => row.department).sort();

const ledger = async (organizationId: string, userId?: string) => (await owner.query(
  `select * from policy_decisions where organization_id = $1 and ($2::uuid is null or actor_user_id = $2) order by created_at`,
  [organizationId, userId ?? null])).rows;
const incidents = async (organizationId: string) => (await owner.query(
  `select i.*, d.rule_id, e.hash as event_hash, e.action from security_incidents i
   join policy_decisions d on d.id = i.policy_decision_id join audit_events e on e.id = i.audit_event_id
   where i.organization_id = $1 order by i.created_at`, [organizationId])).rows;
const chainOf = (organizationId: string) => withContext(db, { organizationId }, verifyAuditChain);

async function grant(organizationId: string, requester: Person, approver: Person, target: Department, { decided = "0 minutes", minutes = 60, status = "approved" } = {}) {
  const { rows } = await owner.query(
    `insert into jit_access_requests
       (organization_id, requester_membership_id, approver_membership_id, target_department, reason, duration_minutes, status, decided_at)
     values ($1, $2, $3, $4, 'quarter end', $5, $6, now() - $7::interval) returning id`,
    [organizationId, requester.membershipId, approver.membershipId, target, minutes, status, decided]);
  return rows[0].id as string;
}

// ------------------------------------------------------------------ a) The decision point

describe("the policy decision point", () => {
  const input = (changes: Partial<PolicyInput> = {}, membership: Partial<NonNullable<PolicyInput["membership"]>> = {}): PolicyInput => ({
    actor: { userId: "u", tokenVersion: 1 },
    membership: { id: "m", status: "active", offboardedAt: null, tokenVersion: 1, department: "finance", workspaceTier: "member", ...membership },
    liveSessionValid: true, targetDepartment: null, action: "records.read", activeJitGrant: false, hasRecentStepUp: false,
    ...changes,
  });

  /** Written out by hand on purpose: which silos each person may read. */
  const MATRIX: Record<Tier, Record<(typeof SILOS)[number], string[]>> = {
    member: { hr: ["hr"], finance: ["finance"], it: ["it"] },
    admin: { hr: ["hr"], finance: ["finance"], it: ["it"] },
    dept_admin: { hr: ["hr"], finance: ["finance"], it: ["it"] },
    leadership: { hr: ["hr", "finance", "it"], finance: ["hr", "finance", "it"], it: ["hr", "finance", "it"] },
  };
  const cells = TIERS.flatMap((workspaceTier) => SILOS.flatMap((department) => SILOS.map((target) => ({ workspaceTier, department, target }))));

  it.each(cells)("$workspaceTier of $department reading $target", ({ workspaceTier, department, target }) => {
    const allowed = MATRIX[workspaceTier][department].includes(target);
    const ask = (activeJitGrant: boolean) => evaluate(input({ targetDepartment: target, activeJitGrant }, { department, workspaceTier }));
    expect(ask(false)).toMatchObject(allowed
      ? { decision: "ALLOW", severity: "info" }
      : { decision: "DENY", ruleId: "department.cross_department", severity: "high" });
    expect(ask(false)).toEqual(ask(false));
    expect(ask(true)).toMatchObject(allowed ? { decision: "ALLOW" } : { decision: "ALLOW", ruleId: "department.jit_grant" });
  });

  it.each(TIERS.flatMap((workspaceTier) => SILOS.map((department) => ({ workspaceTier, department }))))(
    "$workspaceTier of $department offboarding someone", ({ workspaceTier, department }) => {
      const may = workspaceTier === "leadership" || (workspaceTier === "dept_admin" && department === "hr");
      // A grant is for reading. It must never carry someone into an HR action.
      const ask = (hasRecentStepUp: boolean) => evaluate(input(
        { action: "hr.offboard", targetDepartment: "hr", hasRecentStepUp, activeJitGrant: true }, { workspaceTier, department }));
      expect(ask(true).decision).toBe(may ? "ALLOW" : "DENY");
      expect(ask(false)).toMatchObject(may ? { decision: "DENY", ruleId: "step_up.required" } : { decision: "DENY", ruleId: ask(true).ruleId });
    });

  it("refuses a dead identity before it looks at anything else, even for Leadership", () => {
    const boss = { workspaceTier: "leadership" } as const;
    const everything = { targetDepartment: "finance", activeJitGrant: true, hasRecentStepUp: true } as const;
    const cases: [PolicyInput, string, string][] = [
      [input({ ...everything, membership: null }), "membership.none", "warning"],
      // The kill-switch does all three at once. The cause is what the record should name.
      [input({ ...everything, liveSessionValid: false }, { ...boss, status: "suspended", offboardedAt: new Date(), tokenVersion: 2 }), "session.offboarded_replay", "critical"],
      [input(everything, { ...boss, tokenVersion: 2 }), "session.stale_token_version", "critical"],
      [input({ ...everything, actor: { userId: "u", tokenVersion: 3 } }, { ...boss, tokenVersion: 2 }), "session.stale_token_version", "critical"],
      [input(everything, { ...boss, status: "suspended" }), "membership.suspended", "warning"],
      [input({ ...everything, liveSessionValid: false }, boss), "session.not_live", "warning"],
    ];
    for (const [ask, ruleId, severity] of cases) expect(evaluate(ask)).toMatchObject({ decision: "DENY", ruleId, severity });
  });

  it("never lets anyone decide their own request, whatever their tier", () => {
    for (const workspaceTier of TIERS) {
      const ask = (requesterMembershipId?: string) => evaluate(input(
        { action: "request.decide", targetDepartment: "finance", ...(requesterMembershipId && { requesterMembershipId }) }, { workspaceTier }));
      expect(ask("m")).toMatchObject({ decision: "DENY", ruleId: "approval.self_approval", severity: "critical" });
      expect(ask("someone else").decision).toBe(workspaceTier === "member" ? "DENY" : "ALLOW");
      // Not knowing who asked is no reason to trust.
      expect(ask().decision).toBe("DENY");
    }
    expect(evaluate(input({ action: "request.decide", targetDepartment: "hr", requesterMembershipId: "x" }, { workspaceTier: "dept_admin" })))
      .toMatchObject({ decision: "DENY", ruleId: "department.cross_department" });
  });

  it("shows the ledger to department admins and Leadership, and refuses an action it does not know", () => {
    expect(TIERS.map((workspaceTier) => evaluate(input({ action: "decisions.read" }, { workspaceTier })).decision)).toEqual(["DENY", "DENY", "ALLOW", "ALLOW"]);
    expect(evaluate(input({ action: "something.new" as never }, { workspaceTier: "leadership" }))).toMatchObject({ decision: "DENY", ruleId: "action.unknown" });
  });
});

// ------------------------------------------------------------------ b) Between departments

describe("the wall between departments", () => {
  let c: Awaited<ReturnType<typeof workforce<"finance" | "hr" | "it" | "engineer">>>;
  beforeAll(async () => {
    c = await workforce({ finance: ["finance", "dept_admin"], hr: ["hr", "dept_admin"], it: ["it", "dept_admin"], engineer: ["engineering", "member"] });
  });

  it.each(["hr", "it"] as const)("stops the Finance admin reading %s records at the proxy, and leaves the evidence", async (target) => {
    const [ledgerBefore, incidentsBefore] = [await ledger(c.id), await incidents(c.id)];
    const answer = await c.finance.browser.get(records(target));
    expect(answer).toMatchObject({ status: 403, body: { error: { code: "forbidden" } } });
    expect(JSON.stringify(answer.body)).not.toContain("secret");

    const added = (await ledger(c.id)).slice(ledgerBefore.length);
    expect(added).toEqual([expect.objectContaining({
      decision: "DENY", rule_id: "department.cross_department", severity: "high", actor_user_id: c.finance.userId,
      actor_department: "finance", target_department: target, resource_path: records(target), simulated: false,
    })]);
    expect(added[0].latency_us).toBeGreaterThan(0);

    const [incident, ...more] = (await incidents(c.id)).slice(incidentsBefore.length);
    expect(more).toEqual([]);
    expect(incident).toMatchObject({
      status: "open", severity: "high", rule_id: "department.cross_department", action: "access.denied",
      policy_decision_id: added[0].id, audit_event_id: added[0].audit_event_id,
    });
    expect(incident.evidence_hash).toEqual(incident.event_hash);
    expect((await events(c.id, "access.denied")).at(-1)).toMatchObject({
      outcome: "denied", severity: "warning", actor_user_id: c.finance.userId,
      changes: { reason: "department.cross_department", target_department: target },
    });
    expect(await chainOf(c.id)).toMatchObject({ valid: true });
  });

  it("stops the same admin in PostgreSQL, with the proxy out of the way", async () => {
    const finance = as(c.id, c.finance);
    expect(await visibleSilos(finance)).toEqual(["finance"]);
    await withContext(db, finance, async (tx) => {
      for (const target of ["hr", "it"] as const) {
        const theirs = eq(departmentRecords.department, target);
        expect(await tx.select().from(departmentRecords).where(theirs)).toEqual([]);
        expect(await tx.update(departmentRecords).set({ title: "defaced" }).where(theirs).returning()).toEqual([]);
      }
    });
    expect(await errorCode(withContext(db, finance, (tx) =>
      tx.insert(departmentRecords).values({ organizationId: c.id, department: "hr", title: "planted" })))).toBe(RLS_OR_PRIVILEGE);
    expect(await errorCode(withContext(db, finance, (tx) => tx.update(departmentRecords).set({ department: "hr" })))).toBe(RLS_OR_PRIVILEGE);
    expect(await errorCode(withContext(db, finance, (tx) => tx.delete(departmentRecords)))).toBe(RLS_OR_PRIVILEGE);
  });

  it("shows nothing at all without a department, also on a connection that just had one", async () => {
    for (let i = 0; i < 12; i++) {
      expect(await visibleSilos(as(c.id, c.boss))).toHaveLength(3);
      expect(await visibleSilos({ organizationId: c.id, userId: c.finance.userId })).toEqual([]);
      expect(await db.select().from(departmentRecords)).toEqual([]);
    }
  });

  it("lets each admin into their own department and Leadership into all, on both layers", async () => {
    for (const [person, open] of [[c.finance, ["finance"]], [c.hr, ["hr"]], [c.it, ["it"]], [c.boss, ["finance", "hr", "it"]], [c.engineer, []]] as [Person, string[]][]) {
      expect(await visibleSilos(as(c.id, person))).toEqual(open);
      for (const silo of open) {
        const { status, body } = await person.browser.get(records(silo));
        expect([status, body.records.map((r: { title: string }) => r.title)]).toEqual([200, [`${silo} secret`]]);
      }
    }
    expect((await ledger(c.id, c.boss.userId)).filter((d) => d.decision === "ALLOW" && d.rule_id === "department.leadership")).toHaveLength(3);
  });

  it("opens for a live grant only, and both layers agree on when that is", async () => {
    const expectOpen = async (open: boolean) => {
      expect(await visibleSilos(as(c.id, c.engineer))).toEqual(open ? ["it"] : []);
      expect((await c.engineer.browser.get(records("it"))).status).toBe(open ? 200 : 403);
    };
    for (const dead of [
      { status: "pending" }, { status: "rejected" }, { status: "cancelled" }, { decided: "61 minutes" }, { decided: "-5 minutes" },
    ]) { await grant(c.id, c.engineer, c.it, "it", dead); await expectOpen(false); }

    const live = await grant(c.id, c.engineer, c.it, "it", { decided: "59 minutes" });
    await expectOpen(true);
    // It is this person's, for this department, and for reading.
    expect((await c.engineer.browser.get(records("hr"))).status).toBe(403);
    expect(await visibleSilos(as(c.id, c.finance))).toEqual(["finance"]);
    expect(await errorCode(withContext(db, as(c.id, c.engineer), (tx) =>
      tx.insert(departmentRecords).values({ organizationId: c.id, department: "it", title: "planted" })))).toBe(RLS_OR_PRIVILEGE);

    await owner.query("update jit_access_requests set status = 'revoked', revoked_at = now() where id = $1", [live]);
    await expectOpen(false);
  });

  it("treats an unknown department like a page that does not exist", async () => {
    for (const name of ["marketing", "HR", "hr%20", "..%2Fhr", randomUUID()]) expect((await c.finance.browser.get(records(name))).status).toBe(404);
  });

  it("lets a removed person go, and a grant they approved closes with them", async () => {
    const [helper, reader] = [await join(c.boss.browser, "member"), await join(c.boss.browser, "member")];
    await place(helper.membershipId, "it", "dept_admin");
    const people = [helper, reader].map((p, i): Person => ({ ...p, department: i ? "engineering" : "it", tier: i ? "member" : "dept_admin" })) as [Person, Person];
    await grant(c.id, people[1], people[0], "it");
    expect(await visibleSilos(as(c.id, people[1]))).toEqual(["it"]);
    expect((await c.boss.browser.send("DELETE", `/orgs/${c.id}/members/${helper.membershipId}`)).status).toBe(204);
    expect(await visibleSilos(as(c.id, people[1]))).toEqual([]);
  });
});

// ------------------------------------------------------------------ c) The kill-switch

describe("the HR kill-switch", () => {
  const setup = () => workforce({ hr: ["hr", "dept_admin"], victim: ["it", "admin"] });
  const EVERYWHERE = (id: string) => [records("it"), DECISIONS, "/auth/me", "/auth/sessions", `/orgs/${id}/me/permissions`];

  it("ends an already issued, unexpired token on the very next request", async () => {
    const c = await setup();
    const phone = new Browser();
    await phone.login(c.victim.email);
    const { membershipId, browser, userId } = c.victim;
    await owner.query("insert into desk_sessions (organization_id, membership_id) values ($1, $2)", [c.id, membershipId]);
    const live = await grant(c.id, c.victim, c.hr, "hr");
    const waiting = await grant(c.id, c.victim, c.hr, "finance", { status: "pending" });
    const old = await grant(c.id, c.victim, c.hr, "finance", { status: "rejected" });
    for (const path of [records("it"), records("hr"), "/auth/me"]) expect((await browser.get(path)).status).toBe(200);

    await c.hr.browser.stepUp();
    const done = await c.hr.browser.post(offboard(membershipId));
    expect(done).toMatchObject({ status: 200, body: { membershipId, tokenVersion: 2, sessionsRevoked: 2, refreshTokensRevoked: 2, deskSessionsClosed: 1, jitGrantsRevoked: 2 } });

    // Before any replay, because a reused refresh token would end the session by itself and hide a gap here.
    const { rows: [row] } = await owner.query("select status, offboarded_at, token_version from memberships where id = $1", [membershipId]);
    expect(row).toEqual({ status: "suspended", offboarded_at: expect.any(Date), token_version: 2 });
    const count = async (query: string, id: string) => (await owner.query(`select count(*)::int as n from ${query}`, [id])).rows[0].n;
    expect(await count("sessions where user_id = $1 and revoked_at is null", userId)).toBe(0);
    expect(await count("refresh_tokens t join sessions s on s.id = t.session_id where s.user_id = $1 and t.used_at is null", userId)).toBe(0);
    expect(await count("desk_sessions where membership_id = $1 and clocked_out_at is null", membershipId)).toBe(0);
    const { rows: grants } = await owner.query("select id, status from jit_access_requests where requester_membership_id = $1", [membershipId]);
    expect(Object.fromEntries(grants.map((g) => [g.id, g.status]))).toEqual({ [live]: "revoked", [waiting]: "revoked", [old]: "rejected" });

    // The token itself is still perfectly good: signed by us and minutes away from its expiry.
    const claims = await verifyAccessToken(jwtKey, browser.accessToken);
    expect(claims).toMatchObject({ userId, tokenVersion: 1 });
    const { exp } = JSON.parse(Buffer.from(browser.accessToken.split(".")[1]!, "base64url").toString());
    expect(exp * 1000 - Date.now()).toBeGreaterThan(10 * 60_000);
    for (const device of [browser, phone]) {
      for (const path of EVERYWHERE(c.id)) expect([path, (await device.get(path)).status]).toEqual([path, 401]);
      expect((await device.post("/auth/refresh")).status).toBe(401);
    }

    expect(await events(c.id, "members.offboarded")).toEqual([expect.objectContaining({
      outcome: "success", severity: "critical", actor_user_id: c.hr.userId, target_id: membershipId,
      changes: expect.objectContaining({ user_id: userId, token_version: 2, sessions_revoked: 2 }),
    })]);
    const replays = (await incidents(c.id)).filter((i) => i.rule_id === "session.offboarded_replay");
    expect(replays).toHaveLength(4); // Two devices, two v2 routes.
    for (const replay of replays) expect(replay).toMatchObject({ severity: "critical", status: "open" });
    expect(await chainOf(c.id)).toMatchObject({ valid: true });

    // Signing in again works, because the account is theirs, but it leads nowhere near the company.
    await phone.login(c.victim.email);
    expect(phone.organizationId).toBeNull();
    expect((await phone.post("/auth/switch-organization", { organizationId: c.id })).status).toBe(404);
    expect((await phone.get(records("it"))).status).toBe(403);
  });

  it("also ends a token whose session lives on in another company", async () => {
    const c = await setup();
    const other = await signUp();
    await owner.query("insert into memberships (organization_id, user_id) values ($1, $2)", [other.organizationId, c.victim.userId]);
    const { browser } = c.victim;
    const tokenForHere = browser.accessToken;
    await browser.post("/auth/switch-organization", { organizationId: other.organizationId });
    await c.hr.browser.stepUp();
    expect((await c.hr.browser.post(offboard(c.victim.membershipId))).body).toMatchObject({ sessionsRevoked: 0 });

    expect((await browser.get(`/orgs/${other.organizationId}/me/permissions`)).status).toBe(200);
    browser.accessToken = tokenForHere;
    for (const path of EVERYWHERE(c.id)) expect([path, (await browser.get(path)).status]).toEqual([path, 401]);
  });

  it("depends on the version alone, with the session and the membership untouched", async () => {
    const c = await setup();
    const { browser, membershipId, userId, email } = c.victim;
    const before = browser.accessToken;
    await owner.query("update memberships set token_version = token_version + 1 where id = $1", [membershipId]);
    for (const path of EVERYWHERE(c.id)) expect([path, (await browser.get(path)).status]).toEqual([path, 401]);
    // A token without a version counts as the first one, so those issued before v2 die as well.
    const { sessionId } = (await verifyAccessToken(jwtKey, before))!;
    browser.accessToken = await signAccessToken(jwtKey, { userId, sessionId, organizationId: c.id });
    expect((await browser.get("/auth/me")).status).toBe(401);
    // Refresh, sign-in and switching all hand out the current one.
    for (const renew of [() => browser.post("/auth/refresh"), () => browser.login(email), () => browser.post("/auth/switch-organization", { organizationId: c.id })]) {
      expect((await renew()).status).toBe(200);
      expect((await browser.get(records("it"))).status).toBe(200);
    }
    // The version is ours to know.
    expect(JSON.stringify((await browser.get("/auth/me")).body)).not.toContain("ersion");
  });

  it("is only for HR's admin and Leadership, and needs the password again", async () => {
    const c = await workforce({
      hr: ["hr", "dept_admin"], hrAdmin: ["hr", "admin"], hrMember: ["hr", "member"], finance: ["finance", "dept_admin"], victim: ["it", "member"], second: ["it", "member"],
    });
    const people = [c.hr, c.hrAdmin, c.hrMember, c.finance];
    for (const person of [...people, c.victim]) await person.browser.stepUp();
    const attempt = async (by: Person) => {
      const { status, body } = await by.browser.post(offboard(c.victim.membershipId));
      return [status, body.error?.code, (await ledger(c.id, by.userId)).at(-1)?.rule_id];
    };
    expect(await attempt(c.hrAdmin)).toEqual([403, "forbidden", "offboard.not_authorized"]);
    expect(await attempt(c.hrMember)).toEqual([403, "forbidden", "offboard.not_authorized"]);
    expect(await attempt(c.finance)).toEqual([403, "forbidden", "department.cross_department"]);
    expect(await attempt(c.victim)).toEqual([403, "forbidden", "department.cross_department"]);
    const [proof, foreign] = [c.hr.browser.stepUpToken, c.hrAdmin.browser.stepUpToken];
    for (const token of ["", foreign, c.hr.browser.accessToken]) {
      c.hr.browser.stepUpToken = token;
      expect(await attempt(c.hr)).toEqual([403, "step_up_required", "step_up.required"]);
    }
    expect((await c.victim.browser.get("/auth/me")).status).toBe(200);
    c.hr.browser.stepUpToken = proof;
    expect((await attempt(c.hr))[0]).toBe(200);
    expect((await c.boss.browser.post(offboard(c.second.membershipId))).status).toBe(200);
  });

  it("does not reach upwards, sideways into another company, or at oneself, and changes nothing when refused", async () => {
    const c = await workforce({ hr: ["hr", "dept_admin"], chief: ["executive", "leadership"], victim: ["it", "member"] });
    const other = await setup();
    await c.hr.browser.stepUp();
    const code = async (by: Person, id: string) => { const r = await by.browser.post(offboard(id)); return [r.status, r.body.error?.code]; };
    expect(await code(c.hr, c.chief.membershipId)).toEqual([403, "forbidden"]);
    expect(await code(c.hr, c.hr.membershipId)).toEqual([409, "cannot_offboard_yourself"]);
    for (const id of [other.victim.membershipId, randomUUID(), "not-an-id"]) expect(await code(c.hr, id)).toEqual([404, "not_found"]);
    // An Owner of the v1 console outranks HR even without a place in Leadership, and the last one cannot go at all.
    await place(c.boss.membershipId, "engineering", "member");
    expect(await code(c.hr, c.boss.membershipId)).toEqual([403, "forbidden"]);
    await c.chief.browser.stepUp();
    expect(await code(c.chief, c.boss.membershipId)).toEqual([409, "last_owner"]);
    for (const { browser } of [c.chief, c.boss, c.hr, other.victim]) expect((await browser.get("/auth/me")).status).toBe(200);
    const { rows } = await owner.query("select 1 from memberships where organization_id = any($1) and (token_version <> 1 or offboarded_at is not null)", [[c.id, other.id]]);
    expect(rows).toEqual([]);

    expect((await code(c.hr, c.victim.membershipId))[0]).toBe(200);
    expect(await code(c.hr, c.victim.membershipId)).toEqual([409, "already_offboarded"]);
  });

  it("cannot be undone by reactivating the person in the v1 console, nor by the database", async () => {
    const c = await setup();
    await c.boss.browser.post(offboard(c.victim.membershipId));
    expect(await c.boss.browser.send("PATCH", `/orgs/${c.id}/members/${c.victim.membershipId}`, { status: "active" }))
      .toMatchObject({ status: 409, body: { error: { code: "offboarded" } } });
    await expect(owner.query("update memberships set status = 'active' where id = $1", [c.victim.membershipId])).rejects.toMatchObject({ code: CHECK });
  });

  it("wins against refreshes and requests that arrive at the same moment", async () => {
    const c = await setup();
    const devices = [c.victim.browser, new Browser(), new Browser()];
    for (const device of devices.slice(1)) await device.login(c.victim.email);
    const [cut] = await Promise.all([
      c.boss.browser.post(offboard(c.victim.membershipId)),
      ...devices.map((device) => device.post("/auth/refresh")),
      ...devices.map((device) => device.get(records("it"))),
    ]);
    expect(cut!.status).toBe(200);
    for (const device of devices) {
      expect((await device.get(records("it"))).status).toBeGreaterThanOrEqual(401);
      expect((await device.get(`/orgs/${c.id}/me/permissions`)).status).toBe(401);
      expect((await device.post("/auth/refresh")).status).toBe(401);
    }
  });

  it("does not wait for the person's own requests, so they cannot hold it off by keeping one running", async () => {
    const c = await setup();
    const claims = (await verifyAccessToken(jwtKey, c.victim.browser.accessToken))! as CompanyClaims;
    await db.transaction(async (tx) => {
      expect((await enter(tx, claims)).id).toBe(c.victim.membershipId);
      expect((await c.boss.browser.post(offboard(c.victim.membershipId))).status).toBe(200);
      // And that same transaction cannot begin anything new.
      await expect(enter(tx, claims)).rejects.toMatchObject({ status: 401 });
    });
  }, 8000);

  it("two people offboarding each other at once end with one of them, not with an error", async () => {
    const c = await workforce({ first: ["hr", "dept_admin"], second: ["hr", "dept_admin"] });
    for (const { browser } of [c.first, c.second]) await browser.stepUp();
    const results = await Promise.all([
      c.first.browser.post(offboard(c.second.membershipId)), c.second.browser.post(offboard(c.first.membershipId)),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 401]);
  });
});

// ------------------------------------------------------------------ d) What the database refuses by itself

describe("the database, with the service bypassed", () => {
  let c: Awaited<ReturnType<typeof workforce<"finance" | "clerk" | "it">>>;
  let other: Awaited<ReturnType<typeof workforce<never>>>;
  beforeAll(async () => {
    c = await workforce({ finance: ["finance", "dept_admin"], clerk: ["finance", "member"], it: ["it", "dept_admin"] });
    other = await workforce({});
  });
  const insert = (table: string, values: Record<string, unknown>) => {
    const names = Object.keys(values);
    return owner.query(`insert into ${table} (${names.join(", ")}) values (${names.map((_, i) => `$${i + 1}`).join(", ")}) returning id`, Object.values(values));
  };
  const approval = (changes = {}) => ({ organization_id: c.id, kind: "timecard", department: "finance", requester_membership_id: c.clerk.membershipId, ...changes });
  const jit = (changes = {}) => ({ organization_id: c.id, target_department: "it", reason: "x", duration_minutes: 60, requester_membership_id: c.clerk.membershipId, ...changes });
  const exception = (changes = {}) => ({ organization_id: c.id, rule_id: "x", justification: "x", expires_at: new Date(), requester_membership_id: c.boss.membershipId, ...changes });

  it("rejects self-approval on every table, even for the table owner", async () => {
    const own = (id: string) => ({ requester_membership_id: id, approver_membership_id: id });
    await expect(insert("approval_requests", approval(own(c.finance.membershipId)))).rejects.toMatchObject({ code: CHECK, constraint: "approval_requests_no_self_approval" });
    await expect(insert("jit_access_requests", jit(own(c.finance.membershipId)))).rejects.toMatchObject({ code: CHECK, constraint: "jit_access_requests_no_self_approval" });
    await expect(insert("policy_exceptions", exception(own(c.boss.membershipId)))).rejects.toMatchObject({ code: CHECK, constraint: "policy_exceptions_no_self_approval" });
    for (const [table, row] of [["approval_requests", approval()], ["jit_access_requests", jit()], ["policy_exceptions", exception()]] as const) {
      const { rows: [{ id }] } = await insert(table, row);
      await expect(owner.query(`update ${table} set approver_membership_id = requester_membership_id where id = $1`, [id])).rejects.toMatchObject({ code: CHECK });
    }
  });

  it("rejects self-approval from the app itself, and the ways around it", async () => {
    const boss = as(c.id, c.boss);
    const decidedAt = sql`now()`;
    for (const [table, row] of [
      [approvalRequests, { kind: "timecard", department: "finance" }], [jitAccessRequests, { targetDepartment: "it", reason: "x", durationMinutes: 60 }],
    ] as const) {
      const [mine] = await withContext(db, boss, (tx) => tx.insert(table)
        .values({ organizationId: c.id, requesterMembershipId: c.boss.membershipId, ...row } as never).returning()) as { id: string }[];
      const set = (values: object) => errorCode(withContext(db, boss, (tx) => tx.update(table).set(values as never).where(eq(table.id, mine!.id))));
      expect(await set({ status: "approved", decidedAt, approverMembershipId: c.boss.membershipId })).toBe(CHECK);
      // An empty approver satisfies the CHECK, and so does somebody else's name.
      expect(await set({ status: "approved", decidedAt })).toBe(RLS_OR_PRIVILEGE);
      expect(await set({ status: "approved", decidedAt, approverMembershipId: c.it.membershipId })).toBe(RLS_OR_PRIVILEGE);
      // Nor can a request be born approved.
      expect(await errorCode(withContext(db, boss, (tx) => tx.insert(table).values({
        organizationId: c.id, requesterMembershipId: c.boss.membershipId, ...row, status: "approved", decidedAt, approverMembershipId: c.it.membershipId,
      } as never)))).toBe(RLS_OR_PRIVILEGE);
    }
  });

  it("lets a grant be approved only by the target department's admin or Leadership", async () => {
    const approve = async (by: Person) => {
      const { rows: [{ id }] } = await insert("jit_access_requests", jit());
      return withContext(db, as(c.id, by), (tx) => tx.update(jitAccessRequests)
        .set({ status: "approved", decidedAt: sql`now()`, approverMembershipId: by.membershipId }).where(eq(jitAccessRequests.id, id)).returning());
    };
    expect(await approve(c.finance)).toEqual([]); // Not their department, so not even visible.
    expect(await errorCode(approve(c.clerk))).toBe(RLS_OR_PRIVILEGE);
    expect(await approve(c.it)).toHaveLength(1);
    expect(await approve(c.boss)).toHaveLength(1);
  });

  it("limits a grant to 48 hours", async () => {
    for (const minutes of [0, -1, 2881]) await expect(insert("jit_access_requests", jit({ duration_minutes: minutes }))).rejects.toMatchObject({ code: CHECK, constraint: "jit_access_requests_duration" });
    for (const minutes of [1, 2880]) await insert("jit_access_requests", jit({ duration_minutes: minutes }));
  });

  it("never changes or loses a decision", async () => {
    await c.finance.browser.get(records("hr"));
    for (const statement of [sql`update policy_decisions set decision = 'ALLOW'`, sql`delete from policy_decisions`, sql`truncate policy_decisions`]) {
      expect(await errorCode(withContext(db, as(c.id, c.boss), (tx) => tx.execute(statement)))).toBe(RLS_OR_PRIVILEGE);
    }
    for (const statement of ["update policy_decisions set reason = 'x'", "delete from policy_decisions", "truncate policy_decisions cascade"]) {
      await expect(owner.query(statement)).rejects.toMatchObject({ code: RLS_OR_PRIVILEGE });
    }
    // An incident can be worked on, but what it points at stays.
    const change = (set: object) => withContext(db, as(c.id, c.it), (tx) => tx.update(securityIncidents).set(set).returning({ id: securityIncidents.id }));
    expect((await change({ status: "investigating" })).length).toBeGreaterThan(0);
    expect(await errorCode(change({ evidenceHash: Buffer.alloc(32) }))).toBe(RLS_OR_PRIVILEGE);
    expect(await errorCode(withContext(db, as(c.id, c.it), (tx) => tx.delete(securityIncidents)))).toBe(RLS_OR_PRIVILEGE);
    // And the app cannot blame somebody else.
    expect(await errorCode(withContext(db, as(c.id, c.boss), (tx) => tx.insert(policyDecisions).values({
      organizationId: c.id, decision: "ALLOW", ruleId: "x", severity: "info", actorUserId: c.it.userId, resourcePath: "/", latencyUs: 1, reason: "x",
    })))).toBe(RLS_OR_PRIVILEGE);
  });

  it("keeps personal work to the assignee, team work to the department, and incidents to the responders", async () => {
    const [clerk, finance, it] = [as(c.id, c.clerk), as(c.id, c.finance), as(c.id, c.it)];
    await insert("work_items", { organization_id: c.id, department: "finance", scope: "personal", title: "mine", assignee_membership_id: c.clerk.membershipId });
    await insert("work_items", { organization_id: c.id, department: "finance", title: "ours" });
    const titles = async (context: RequestContext) => (await withContext(db, context, (tx) => tx.select().from(workItems))).map((w) => w.title).sort();
    expect([await titles(clerk), await titles(finance), await titles(it), await titles(as(c.id, c.boss))]).toEqual([["mine", "ours"], ["ours"], [], ["ours"]]);
    const seen = async (context: RequestContext) => (await withContext(db, context, (tx) => tx.select().from(securityIncidents))).length;
    await c.finance.browser.get(records("hr"));
    expect([await seen(clerk), await seen(finance)]).toEqual([0, 0]);
    expect(await seen(it)).toBeGreaterThan(0);
  });

  it("keeps every v2 table inside its company, with links that cannot cross", async () => {
    await c.finance.browser.get(records("hr")); // A decision and an incident.
    await insert("desk_sessions", { organization_id: c.id, membership_id: c.boss.membershipId });
    for (const [table, row] of [["approval_requests", approval()], ["jit_access_requests", jit()], ["policy_exceptions", exception()], ["work_items", { organization_id: c.id, department: "it", title: "x" }]] as const) await insert(table, row);
    for (const table of [deskSessions, workItems, approvalRequests, departmentRecords, policyExceptions, jitAccessRequests, policyDecisions, securityIncidents]) {
      const orgs = async (context: RequestContext) => new Set((await withContext(db, context, (tx) => tx.select({ org: table.organizationId }).from(table))).map((r) => r.org));
      expect(await orgs(as(c.id, c.boss))).toEqual(new Set([c.id]));
      expect(await orgs(as(other.id, other.boss))).not.toContain(c.id);
      expect(await db.select().from(table)).toEqual([]);
    }
    const foreign = other.boss.membershipId;
    const { rows: [event] } = await owner.query("select id from audit_events where organization_id = $1 limit 1", [other.id]);
    for (const attempt of [
      () => insert("desk_sessions", { organization_id: c.id, membership_id: foreign }),
      () => insert("work_items", { organization_id: c.id, department: "it", title: "x", assignee_membership_id: foreign }),
      () => insert("approval_requests", approval({ requester_membership_id: foreign })), () => insert("jit_access_requests", jit({ approver_membership_id: foreign })),
      () => insert("policy_exceptions", exception({ approver_membership_id: foreign })),
      () => insert("department_records", { organization_id: c.id, department: "it", title: "x", created_by_membership_id: foreign }),
      () => insert("policy_decisions", { organization_id: c.id, decision: "DENY", rule_id: "x", severity: "high", actor_user_id: c.boss.userId, resource_path: "/", latency_us: 1, reason: "x", audit_event_id: event.id }),
    ]) await expect(attempt()).rejects.toMatchObject({ code: FOREIGN_KEY });
  });
});

// ------------------------------------------------------------------ Owners

describe("Owners", () => {
  const standing = async (membershipId: string) => {
    const { rows: [row] } = await owner.query("select department, workspace_tier from memberships where id = $1", [membershipId]);
    return [row.department, row.workspace_tier];
  };

  it("belong to executive Leadership from the moment they become one, however that happens", async () => {
    const c = await workforce({ heir: ["it", "member"], partner: ["finance", "admin"], chief: ["finance", "leadership"], bystander: ["it", "admin"] });
    const ownerRole = await roleId(c.id, "owner");
    expect(await standing(c.boss.membershipId)).toEqual(["executive", "leadership"]);
    const invited = await join(c.boss.browser, "owner");
    expect(await standing(invited.membershipId)).toEqual(["executive", "leadership"]);

    expect((await c.boss.browser.send("PUT", `/orgs/${c.id}/members/${c.partner.membershipId}/roles`, { roleIds: [ownerRole] })).status).toBe(204);
    expect(await standing(c.partner.membershipId)).toEqual(["executive", "leadership"]);
    await c.boss.browser.touch();
    expect((await c.boss.browser.post(`/orgs/${c.id}/transfer-ownership`, { membershipId: c.heir.membershipId })).status).toBe(204);
    expect(await standing(c.heir.membershipId)).toEqual(["executive", "leadership"]);
    // It holds for the token they already have.
    expect((await c.heir.browser.get(records("hr"))).status).toBe(200);

    // Someone placed in Leadership on purpose stays in their department, and nobody else is touched.
    expect((await c.heir.browser.stepUp()).status).toBe(200);
    expect((await c.heir.browser.send("PUT", `/orgs/${c.id}/members/${c.chief.membershipId}/roles`, { roleIds: [ownerRole] })).status).toBe(204);
    expect(await standing(c.chief.membershipId)).toEqual(["finance", "leadership"]);
    expect(await standing(c.bystander.membershipId)).toEqual(["it", "admin"]);
  });

  it("leave Leadership when they hand over the company, and only then", async () => {
    const c = await workforce({ heir: ["it", "member"], next: ["it", "member"], partner: ["finance", "leadership"] });
    const give = async (by: Person, to: Person) => {
      await by.browser.stepUp();
      await by.browser.touch();
      expect((await by.browser.post(`/orgs/${c.id}/transfer-ownership`, { membershipId: to.membershipId })).status).toBe(204);
    };
    const roles = async (of: Person, role: "owner" | "admin") => expect((await c.boss.browser.send(
      "PUT", `/orgs/${c.id}/members/${of.membershipId}/roles`, { roleIds: [await roleId(c.id, role)] })).status).toBe(204);
    // Taking the role away in the console leaves the placement alone.
    await roles(c.partner, "owner");
    await roles(c.partner, "admin");
    expect(await standing(c.partner.membershipId)).toEqual(["finance", "leadership"]);
    await roles(c.partner, "owner");

    expect((await c.boss.browser.get(records("hr"))).status).toBe(200);
    await give(c.boss, c.heir);
    expect(await standing(c.boss.membershipId)).toEqual(["engineering", "member"]);
    // At once, for the token they already have.
    for (const path of [records("hr"), records("executive"), DECISIONS]) expect([path, (await c.boss.browser.get(path)).status]).toEqual([path, 403]);
    expect((await c.boss.browser.post(offboard(c.heir.membershipId))).status).toBe(403);
    expect((await events(c.id, "org.ownership_transferred")).at(-1).changes).toMatchObject({ left_leadership: true });

    // A department they were placed in on purpose stays theirs.
    await give(c.partner, c.next);
    expect(await standing(c.partner.membershipId)).toEqual(["finance", "member"]);
  });

  it("are the only role that does so", async () => {
    const { browser } = await signUp();
    await browser.stepUp();
    for (const role of ["admin", "auditor", "member"] as const) {
      expect([role, await standing((await join(browser, role)).membershipId)]).toEqual([role, ["engineering", "member"]]);
    }
  });
});

// ------------------------------------------------------------------ The control plane's own endpoints

describe("the control plane endpoints", () => {
  let c: Awaited<ReturnType<typeof workforce<"finance" | "it" | "engineer">>>;
  beforeAll(async () => { c = await workforce({ finance: ["finance", "dept_admin"], it: ["it", "dept_admin"], engineer: ["engineering", "member"] }); });

  it("answer nothing without a token, and nothing outside the route table", async () => {
    const nobody = new Browser();
    for (const [method, path] of [["GET", DECISIONS], ["POST", SIMULATE], ["GET", records("hr")], ["POST", offboard(randomUUID())]] as const) {
      expect([path, (await nobody.send(method, path)).status]).toEqual([path, 401]);
    }
    for (const [method, path] of [["GET", "/api/v2"], ["GET", "/api/v2/nothing"], ["DELETE", DECISIONS], ["GET", SIMULATE], ["GET", `${DECISIONS}/`]] as const) {
      expect([path, (await c.boss.browser.send(method, path)).status]).toEqual([path, 404]);
    }
    // A handler that somebody mounts later without a policy stays out of reach.
    const app = buildApp(0);
    app.get("/api/v2/forgotten", (x) => x.text("open"));
    expect((await app.request("/api/v2/forgotten", { headers: { "x-test-ip": randomIp() } })).status).toBe(404);
  });

  it("shows decisions newest first, to admins only their own department's, and not its own polling", async () => {
    await c.finance.browser.get(records("it"));
    await c.engineer.browser.get(records("finance"));
    await c.it.browser.get(records("it"));
    const feed = async (by: Person, query = "") => (await by.browser.get(`${DECISIONS}${query}`)).body.decisions as { actorDepartment: string; targetDepartment: string; decision: string; latencyUs: number; createdAt: string; resourcePath: string }[];
    for (let i = 0; i < 3; i++) await feed(c.boss);
    const all = await feed(c.boss);
    expect(all.slice(0, 3).map((d) => [d.decision, d.actorDepartment, d.targetDepartment])).toEqual([["ALLOW", "it", "it"], ["DENY", "engineering", "finance"], ["DENY", "finance", "it"]]);
    expect(all[0]).toMatchObject({ latencyUs: expect.any(Number), resourcePath: records("it") });
    expect(await feed(c.boss, "?limit=1")).toEqual([all[0]]);
    for (const d of await feed(c.finance)) expect([d.actorDepartment, d.targetDepartment]).toContain("finance");
    expect((await c.engineer.browser.get(DECISIONS)).status).toBe(403);
    expect((await c.boss.browser.get(`${DECISIONS}?limit=101`)).status).toBe(400);
    expect((await c.boss.browser.get(`${DECISIONS}?limit=5&limit=6`)).status).toBe(400);
  });

  it.each([
    ["cross_department_read", "department.cross_department", "high"], ["offboarded_token_replay", "session.offboarded_replay", "critical"],
    ["self_approval", "approval.self_approval", "critical"],
  ])("rehearses %s with the real decision point, and raises no alarm", async (scenario, ruleId, severity) => {
    const before = await incidents(c.id);
    for (const person of [c.boss, c.engineer]) {
      const { status, body } = await person.browser.post(SIMULATE, { scenario });
      expect([status, body]).toEqual([200, expect.objectContaining({ scenario, simulated: true, decision: "DENY", ruleId, severity })]);
      expect((await ledger(c.id, person.userId)).find((d) => d.id === body.decisionId)).toMatchObject({ simulated: true, decision: "DENY", rule_id: ruleId, audit_event_id: expect.any(String) });
      expect((await person.browser.get("/auth/me")).status).toBe(200);
    }
    expect(await incidents(c.id)).toEqual(before);
    expect((await events(c.id, "policy.breach_simulated")).at(-1)).toMatchObject({ severity: "info", outcome: "denied", changes: { scenario, reason: ruleId } });
  });

  it("refuses an unknown rehearsal, and too many of them", async () => {
    const { browser } = c.finance;
    for (const body of [{}, { scenario: "drop_tables" }, { scenario: "self_approval", organizationId: randomUUID() }]) expect((await browser.post(SIMULATE, body)).status).toBe(400);
    const statuses = [];
    for (let i = 0; i < 31; i++) statuses.push((await browser.post(SIMULATE, { scenario: "self_approval" })).status);
    expect(statuses.lastIndexOf(200)).toBeLessThan(30);
    expect(statuses.at(-1)).toBe(429);
  });

  it("let a public demo account rehearse but not offboard", async () => {
    const guarded = buildApp(0, {}, { guardDemo: true });
    const demo = await join(c.boss.browser, "member", `${randomUUID()}@heimdall.example`);
    await place(demo.membershipId, "hr", "dept_admin");
    const visitor = new Browser(randomIp(), guarded);
    await visitor.login(demo.email, PASSWORD);
    await visitor.stepUp();
    expect((await visitor.post(SIMULATE, { scenario: "self_approval" })).status).toBe(200);
    expect(await visitor.post(offboard(c.engineer.membershipId))).toMatchObject({ status: 403, body: { error: { code: "demo_account" } } });
    expect((await c.engineer.browser.get("/auth/me")).status).toBe(200);
    expect((await events(c.id, "policy.breach_simulated")).at(-1)).toMatchObject({ ip: null });
  });

  it("cannot be flooded: after 100 refusals one person's further attempts are turned away unrecorded", async () => {
    const { browser, userId } = await join(c.boss.browser, "member");
    const statuses = [];
    for (let i = 0; i < 102; i++) statuses.push((await browser.get(records("hr"))).status);
    expect([statuses[99], statuses[100], statuses[101]]).toEqual([403, 429, 429]);
    expect((await ledger(c.id, userId)).length).toBe(100);
  });
});
