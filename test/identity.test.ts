/** The corporate identity: who may change a person's name and photo, what is written down, and what stays separate. */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { evaluate } from "../src/control-plane/pdp.js";
import { withContext } from "../src/db/client.js";
import { memberships } from "../src/db/schema/index.js";
import { Browser, buildApp, events, join, signUp } from "./auth-helpers.js";
import { CHECK, closeAll, db, errorCode, RLS_OR_PRIVILEGE } from "./helpers.js";
import { as, chainOf, incidents, ledger, type Person, place, type Tier, workforce } from "./workforce.js";

afterAll(closeAll);

const identity = (membershipId: string) => `/api/v2/ems/members/${membershipId}/identity`;
const OLD_PATH = "/auth/me/avatar";
const photo = (size = 600) => `data:image/png;base64,${Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), Buffer.alloc(size, 7)]).toString("base64")}`;
const forbidden = { status: 403, body: { error: { code: "forbidden" } } };
const change = (by: Person, target: Person, json: unknown) => by.browser.send("PATCH", identity(target.membershipId), json);
/** How a person looks to a colleague, and to themselves. */
async function looks(viewer: Browser, organizationId: string, person: Person) {
  const [v1, v2, me] = [await viewer.get(`/orgs/${organizationId}/members`), await viewer.get("/api/v2/ems/members"), await person.browser.get("/auth/me")];
  const mine = v1.body.members.find((member: { userId: string }) => member.userId === person.userId);
  expect(v2.body.members.find((member: { userId: string }) => member.userId === person.userId).name).toBe(mine.name);
  expect(me.body.user).toMatchObject({ name: mine.name, avatarUrl: mine.avatarUrl });
  return { name: mine.name, avatarUrl: mine.avatarUrl };
}
const company = () => workforce({
  member: ["engineering", "member"], admin: ["engineering", "admin"], finance: ["finance", "dept_admin"], it: ["it", "dept_admin"],
  hrMember: ["hr", "member"], hrAdmin: ["hr", "admin"], hr: ["hr", "dept_admin"], leader: ["executive", "leadership"],
});
let c: Awaited<ReturnType<typeof company>>;
beforeAll(async () => { c = await company(); });

describe("the decision", () => {
  it("is yes for HR's Department Admin and Leadership, and a high refusal for everyone else", () => {
    for (const department of ["engineering", "hr", "finance", "it", "executive"] as const) for (const workspaceTier of ["member", "admin", "dept_admin", "leadership"] as Tier[]) {
      const { decision, ruleId, severity } = evaluate({
        actor: { userId: "u", tokenVersion: 1 }, membership: { id: "me", status: "active", offboardedAt: null, tokenVersion: 1, department, workspaceTier },
        liveSessionValid: true, targetDepartment: "hr", action: "identity.update", activeJitGrant: true, hasRecentStepUp: true, isAuditor: true,
      });
      const may = workspaceTier === "leadership" || (department === "hr" && workspaceTier === "dept_admin");
      expect([department, workspaceTier, decision, ruleId, severity]).toEqual([department, workspaceTier, ...(may ? ["ALLOW", "identity.people_authority", "info"] : ["DENY", "identity.not_authorized", "high"])]);
    }
  });
});

describe("the identity of Leadership", () => {
  it("is for Leadership alone to decide, and an HR admin still has their own", () => {
    const ask = (department: "hr" | "executive", workspaceTier: Tier, subjectMembershipId: string) => evaluate({
      actor: { userId: "u", tokenVersion: 1 }, membership: { id: "me", status: "active", offboardedAt: null, tokenVersion: 1, department, workspaceTier },
      liveSessionValid: true, targetDepartment: "hr", action: "identity.update", activeJitGrant: false, hasRecentStepUp: false, subjectMembershipId, subjectInLeadership: true,
    });
    expect(ask("hr", "dept_admin", "x")).toMatchObject({ decision: "DENY", ruleId: "identity.leadership_only", severity: "high" });
    expect(ask("hr", "dept_admin", "me").decision).toBe("ALLOW"); // An Owner whom Leadership placed at the head of HR.
    expect(ask("executive", "leadership", "x").decision).toBe("ALLOW");
    expect(ask("hr", "member", "x").ruleId).toBe("identity.not_authorized");
  });

  it("is refused to HR, for an Owner in any place too, with an incident, and open to another member of Leadership", async () => {
    const one = await workforce({ hr: ["hr", "dept_admin"], leader: ["executive", "leadership"] });
    const refused = async (target: Person, json: unknown) => {
      const before = await looks(one.boss.browser, one.id, target);
      const raised = (await incidents(one.id)).length;
      expect(await change(one.hr, target, json)).toMatchObject(forbidden);
      expect((await incidents(one.id)).slice(raised)).toMatchObject([{ rule_id: "identity.leadership_only", severity: "high", status: "open" }]);
      expect((await events(one.id, "access.denied")).at(-1)).toMatchObject({ actor_user_id: one.hr.userId, changes: { reason: "identity.leadership_only" } });
      expect(await looks(one.boss.browser, one.id, target)).toEqual(before);
    };
    await refused(one.leader, { name: "Defaced" });
    await refused(one.leader, { avatarUrl: photo() });
    await refused(one.boss, { avatarUrl: null });
    await place(one.boss.membershipId, "finance", "member");
    await refused(one.boss, { name: "Defaced" });
    await place(one.boss.membershipId, "executive", "leadership");
    expect(await errorCode(withContext(db, as(one.id, one.hr), (tx) => tx.update(memberships).set({ name: "Defaced" }).where(eq(memberships.id, one.leader.membershipId))))).toBe(RLS_OR_PRIVILEGE);
    expect(await change(one.boss, one.leader, { name: "Freya" })).toMatchObject({ status: 200, body: { name: "Freya" } });
    expect(await change(one.leader, one.boss, { name: "Fahim" })).toMatchObject({ status: 200, body: { name: "Fahim" } });
    expect(await chainOf(one.id)).toMatchObject({ valid: true });
  });
});

describe("HR and Leadership", () => {
  it.each(["hr", "leader", "boss"] as const)("%s changes a member's name and photo, everyone sees it, and the chain says who, whom and what", async (who) => {
    const [by, target] = [c[who], c.member];
    const before = await looks(c.boss.browser, c.id, target);
    const count = async (action: string) => (await events(c.id, action)).length;
    const [names, updates, removals] = [await count("identity.name_updated"), await count("identity.avatar_updated"), await count("identity.avatar_removed")];

    const name = `Renamed by ${who}`;
    expect(await change(by, target, { name: `  ${name} `, avatarUrl: photo(992) })).toMatchObject({ status: 200, body: { membershipId: target.membershipId, name, avatarUrl: photo(992) } });
    expect((await ledger(c.id, by.userId)).at(-1)).toMatchObject({ decision: "ALLOW", rule_id: "identity.people_authority" });
    expect(await looks(c.boss.browser, c.id, target)).toEqual({ name, avatarUrl: photo(992) });
    const about = { outcome: "success", actor_user_id: by.userId, target_id: target.userId };
    expect((await events(c.id, "identity.name_updated")).slice(names)).toMatchObject([{ ...about, changes: { membership_id: target.membershipId, from: before.name, to: name } }]);
    expect((await events(c.id, "identity.avatar_updated")).slice(updates)).toMatchObject([{ ...about, changes: { membership_id: target.membershipId, from: null, to: { type: "image/png", bytes: 1000 } } }]);

    expect(await change(by, target, { name, avatarUrl: photo(992) })).toMatchObject({ status: 200 }); // Changes nothing, so it logs nothing.
    expect(await change(by, target, { avatarUrl: null })).toMatchObject({ status: 200, body: { name, avatarUrl: null } });
    expect(await change(by, target, { avatarUrl: null })).toMatchObject({ status: 200 });
    expect((await events(c.id, "identity.avatar_removed")).slice(removals)).toMatchObject([{ ...about, changes: { from: { type: "image/png", bytes: 1000 }, to: null } }]);
    expect([await count("identity.name_updated"), await count("identity.avatar_updated")]).toEqual([names + 1, updates + 1]);
    expect(await looks(c.boss.browser, c.id, target)).toEqual({ name, avatarUrl: null });

    expect(JSON.stringify(await events(c.id))).not.toContain("base64");
    expect(await chainOf(c.id)).toMatchObject({ valid: true });
  });

  it("change their own as well, also over the old path", async () => {
    expect(await change(c.hr, c.hr, { name: "Sofia" })).toMatchObject({ status: 200, body: { name: "Sofia" } });
    expect(await c.hr.browser.send("PATCH", OLD_PATH, { avatarUrl: photo() })).toMatchObject({ status: 200, body: { avatarUrl: photo() } });
    expect(await looks(c.boss.browser, c.id, c.hr)).toEqual({ name: "Sofia", avatarUrl: photo() });
    expect((await c.hr.browser.send("DELETE", OLD_PATH)).status).toBe(204);
    expect((await events(c.id, "identity.avatar_removed")).at(-1)).toMatchObject({ actor_user_id: c.hr.userId, target_id: c.hr.userId });
  });

  it("are found under the new name in the member search", async () => {
    await change(c.hr, c.finance, { name: "Marcus Webb-Lindqvist" });
    const { members } = (await c.boss.browser.get(`/orgs/${c.id}/members?search=webb-lind`)).body;
    expect(members.map((member: { userId: string }) => member.userId)).toEqual([c.finance.userId]);
  });

  it.each([
    ["nothing", {}], ["an empty name", { name: "  " }], ["a long name", { name: "x".repeat(101) }], ["no name", { name: null }], ["a line break in a name", { name: "A\nB" }],
    ["a script in a picture", { avatarUrl: `data:image/svg+xml;base64,${Buffer.from("<svg/>").toString("base64")}` }], ["a page that calls itself a PNG", { avatarUrl: `data:image/png;base64,${Buffer.from("<script>").toString("base64")}` }],
    ["another server's picture", { avatarUrl: "https://tracker.example/pixel.png" }], ["a picture above 48 KB", { avatarUrl: photo(49_200) }],
    ["any other field", { name: "Fine", workspaceTier: "leadership" }],
  ])("cannot send %s", async (_, json) => {
    const before = await looks(c.boss.browser, c.id, c.it);
    expect(await change(c.hr, c.it, json)).toMatchObject({ status: 400, body: { error: { code: "invalid_request" } } });
    expect(await looks(c.boss.browser, c.id, c.it)).toEqual(before);
  });

  it("may send a picture of the full size on this path, and the usual 16 KB on the others", async () => {
    expect((await change(c.leader, c.it, { avatarUrl: photo(48_000) })).status).toBe(200);
    expect(await change(c.leader, c.it, { avatarUrl: photo(200_000) })).toMatchObject({ status: 413 });
    expect((await c.hr.browser.send("PATCH", identity(c.it.membershipId).replace("identity", "placement"), { x: "x".repeat(20_000) })).status).toBe(413);
  });

  it("cannot reach into another company, nor change someone who was offboarded", async () => {
    const other = await workforce({ hr: ["hr", "dept_admin"] });
    expect(await change(other.hr, c.member, { name: "Defaced" })).toMatchObject({ status: 404 });
    const leaver = await join(c.boss.browser, "member");
    expect((await c.boss.browser.post(`/api/v2/ems/hr/offboard/${leaver.membershipId}`)).status).toBe(200);
    expect(await change(c.hr, leaver as Person, { name: "Gone" })).toMatchObject({ status: 409, body: { error: { code: "already_offboarded" } } });
  });

  it("change at most 20 photos an hour", async () => {
    const one = await workforce({ hr: ["hr", "dept_admin"], member: ["it", "member"] });
    for (let i = 0; i < 20; i++) expect((await change(one.hr, one.member, { avatarUrl: photo(30 + i) })).status).toBe(200);
    const refused = await one.hr.browser.send("PATCH", OLD_PATH, { avatarUrl: photo() });
    expect([refused.status, Number(refused.headers.get("retry-after")) > 0]).toEqual([429, true]);
    expect((await change(one.hr, one.member, { name: "Still possible" })).status).toBe(200);
  });
});

describe("everyone else", () => {
  it.each(["member", "admin", "finance", "it", "hrMember", "hrAdmin"] as const)("%s is refused on every path, for themselves and for others, and each try is evidence", async (who) => {
    const by = c[who];
    const [mine, hers] = [await looks(c.boss.browser, c.id, by), await looks(c.boss.browser, c.id, c.leader)];
    const [rulings, denials, open] = [(await ledger(c.id, by.userId)).length, (await events(c.id, "access.denied")).length, (await incidents(c.id)).length];
    const tries: [string, string, unknown][] = [
      ["PATCH", OLD_PATH, { avatarUrl: photo() }], ["DELETE", OLD_PATH, undefined], ["PATCH", identity(by.membershipId), { name: "Promoted" }],
      ["PATCH", identity(by.membershipId), { avatarUrl: null }], ["PATCH", identity(c.leader.membershipId), { name: "Defaced", avatarUrl: photo() }],
    ];
    for (const [method, path, json] of tries) expect([path, await by.browser.send(method, path, json)]).toMatchObject([path, forbidden]);

    expect((await ledger(c.id, by.userId)).slice(rulings).filter((r) => r.rule_id === "identity.not_authorized"))
      .toEqual(tries.map(([, path]) => expect.objectContaining({ decision: "DENY", severity: "high", target_department: "hr", resource_path: path.startsWith("/api") ? path : `/v1${path}` })));
    const denied = (await events(c.id, "access.denied")).slice(denials);
    expect(denied).toHaveLength(tries.length);
    for (const event of denied) expect(event).toMatchObject({ outcome: "denied", actor_user_id: by.userId, target_id: "identity.not_authorized", changes: { reason: "identity.not_authorized" } });
    const raised = (await incidents(c.id)).slice(open);
    expect(raised.map((i) => [i.rule_id, i.severity, i.status])).toEqual(tries.map(() => ["identity.not_authorized", "high", "open"]));
    for (const incident of raised) expect(incident.evidence_hash).toEqual(incident.event_hash);
    expect(JSON.stringify(denied)).not.toContain("base64");
    expect([await looks(c.boss.browser, c.id, by), await looks(c.boss.browser, c.id, c.leader)]).toEqual([mine, hers]);
    expect(await chainOf(c.id)).toMatchObject({ valid: true });
  });

  it("is refused by the database as well, whatever the code above it does", async () => {
    const write = (by: Person, set: { name?: string; avatarUrl?: string }) =>
      errorCode(withContext(db, as(c.id, by), (tx) => tx.update(memberships).set(set).where(eq(memberships.id, c.member.membershipId))));
    for (const by of [c.member, c.admin, c.finance, c.hrAdmin]) {
      expect(await write(by, { name: "Defaced" })).toBe(RLS_OR_PRIVILEGE);
      expect(await write(by, { avatarUrl: photo() })).toBe(RLS_OR_PRIVILEGE);
    }
    expect(await write(c.hr, { avatarUrl: "https://tracker.example/pixel.png" })).toBe(CHECK);
    expect(await write(c.hr, { avatarUrl: `data:image/png;base64,${"A".repeat(65_536)}` })).toBe(CHECK);
    expect(await write(c.hr, { avatarUrl: photo() })).toBeUndefined();
    await change(c.hr, c.member, { avatarUrl: null });
  });

  it("cannot get around it with a company of their own, whose Owner they are", async () => {
    const before = await looks(c.boss.browser, c.id, c.admin);
    const { browser } = c.admin;
    await browser.stepUp();
    const made = await browser.post("/orgs", { name: "My own" });
    expect(made.status).toBe(201);
    await browser.post("/auth/switch-organization", { organizationId: made.body.organization?.id ?? made.body.id });
    expect((await browser.send("PATCH", OLD_PATH, { avatarUrl: photo() })).status).toBe(200);
    const own = (await browser.get("/api/v2/ems/members")).body.members[0].membershipId;
    expect((await browser.send("PATCH", identity(own), { name: "The Real CEO" })).status).toBe(200);
    expect((await browser.get("/auth/me")).body.user).toMatchObject({ name: "The Real CEO", avatarUrl: photo() });
    // Here, nothing has changed.
    await browser.post("/auth/switch-organization", { organizationId: c.id });
    expect(await looks(c.boss.browser, c.id, c.admin)).toEqual(before);
  });
});

describe("a public demo account", () => {
  it("can change no identity, HR's and Leadership's included", async () => {
    const guarded = buildApp(0, {}, { guardDemo: true });
    const boss = await signUp();
    await boss.browser.stepUp();
    const email = `hr-${Date.now()}@heimdall.example`;
    const persona = await join(boss.browser, "member", email);
    for (const [department, tier] of [["hr", "dept_admin"], ["executive", "leadership"]] as const) {
      await place(persona.membershipId, department, tier);
      const visitor = new Browser(undefined, guarded);
      await visitor.login(email);
      for (const [method, path, json] of [["PATCH", identity(persona.membershipId), { name: "Defaced" }], ["PATCH", OLD_PATH, { avatarUrl: photo() }], ["DELETE", OLD_PATH, undefined]] as const) {
        expect(await visitor.send(method, path, json)).toMatchObject({ status: 403, body: { error: { code: "demo_account" } } });
      }
      expect((await visitor.get("/auth/me")).body.user).toMatchObject({ name: "member", avatarUrl: null });
    }
    expect(await incidents(boss.organizationId)).toEqual([]);
  });
});
