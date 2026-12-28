import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { ACCESS_TOKEN_LIFETIME_SECONDS, signAccessToken, signStepUpToken } from "../src/auth/access-token.js";
import { verifyAuditChain } from "../src/db/audit.js";
import { withContext } from "../src/db/client.js";
import { companyRoutes } from "../src/http/company-routes.js";
import { outranks } from "../src/orgs/access.js";
import { createOrganizationService } from "../src/orgs/service.js";
import type { Permission } from "../src/db/permissions.js";
import {
  addMember, app, Browser, events, isLeaked, join, jwtKey, mailTo, ORIGIN, passTime, PASSWORD, randomEmail, roleId, signUp,
  type SystemRole, tokenFrom,
} from "./auth-helpers.js";
import { closeAll, db, owner } from "./helpers.js";

afterAll(closeAll);

type Joined = Awaited<ReturnType<typeof join>>;

/** A company with an Owner, two Admins, an Auditor and a Member, all signed in, stepped up and verified on their device. */
async function company() {
  const boss = await signUp();
  await boss.browser.stepUp();
  const [admin, admin2, auditor, member] = await Promise.all(
    (["admin", "admin", "auditor", "member"] as const).map((role) => join(boss.browser, role))) as [Joined, Joined, Joined, Joined];
  await Promise.all([admin, admin2, auditor, member].map((person) => person.browser.stepUp()));
  await Promise.all([boss, admin, admin2, auditor, member].map((person) => person.browser.touch()));
  const { rows } = await owner.query(
    "select id from memberships where organization_id = $1 and user_id = $2", [boss.organizationId, boss.userId]);
  const id = boss.organizationId;
  const roles = Object.fromEntries(await Promise.all(
    (["owner", "admin", "auditor", "member"] as const).map(async (role) => [role, await roleId(id, role)]))) as Record<SystemRole, string>;
  return {
    id, path: `/orgs/${id}`, roles, admin, admin2, auditor, member,
    boss: { ...boss, membershipId: rows[0].id as string },
  };
}
type Company = Awaited<ReturnType<typeof company>>;

const setRoles = (by: Browser, c: Company, membershipId: string, ...roleIds: string[]) =>
  by.send("PUT", `${c.path}/members/${membershipId}/roles`, { roleIds });
const setStatus = (by: Browser, c: Company, membershipId: string, status: string) =>
  by.send("PATCH", `${c.path}/members/${membershipId}`, { status });
const remove = (by: Browser, c: Company, membershipId: string) => by.send("DELETE", `${c.path}/members/${membershipId}`);

const rolesOf = async (membershipId: string) =>
  (await owner.query(
    "select r.name from membership_roles mr join roles r on r.id = mr.role_id where membership_id = $1 order by 1", [membershipId],
  )).rows.map((row) => row.name);
const denials = async (organizationId: string) =>
  (await events(organizationId, "access.denied")).map((event) => event.changes.reason);

/** Written out by hand on purpose: it must not be derived from the code it checks. */
const EVERYONE: SystemRole[] = ["owner", "admin", "auditor", "member"];
const MATRIX: Record<string, SystemRole[]> = {
  "GET /": EVERYONE,
  "PATCH /": ["owner"],
  "DELETE /": ["owner"],
  "POST /transfer-ownership": ["owner"],
  "GET /me/permissions": EVERYONE,
  "GET /members": EVERYONE,
  "PUT /members/:id/roles": ["owner", "admin"],
  "PATCH /members/:id": ["owner", "admin"],
  "DELETE /members/:id": ["owner", "admin"],
  "POST /members/:id/reset-biometrics": ["owner"], // The service asks for an Owner on top of members.update.
  "GET /roles": ["owner", "admin", "auditor"],
  "GET /invitations": ["owner", "admin"],
  "POST /invitations": ["owner", "admin"],
  "DELETE /invitations/:id": ["owner", "admin"],
  "GET /audit-events": ["owner", "admin", "auditor"],
  "POST /audit-events/verify": ["owner", "admin", "auditor"],
  "POST /audit-events/anchor": ["owner", "admin", "auditor"],
  "POST /audit-events/export": ["owner", "admin", "auditor"],
};
const BIOMETRIC = ["DELETE /", "POST /transfer-ownership", "POST /members/:id/reset-biometrics"];
const STEP_UP = [...BIOMETRIC, "PUT /members/:id/roles", "PATCH /members/:id", "DELETE /members/:id", "POST /invitations", "POST /audit-events/export"];

const calls = Object.keys(MATRIX).map((key) => {
  const [method, path] = key.split(" ") as [string, string];
  return { key, method, path: (path === "/" ? "" : path).replace(":id", randomUUID()) };
});
const call = (by: Browser, base: string, { method, path }: (typeof calls)[number]) =>
  by.send(method, `${base}${path}`, method === "GET" ? undefined : {});

describe("deny by default", () => {
  it("has every company route in the permission matrix, and no route outside the guarded table", () => {
    const table = companyRoutes(undefined as never, undefined as never);
    expect(table.map((r) => `${r.method} ${r.path}`).sort()).toEqual(Object.keys(MATRIX).sort());
    expect(table.filter((r) => r.stepUp).map((r) => `${r.method} ${r.path}`).sort()).toEqual([...STEP_UP].sort());
    expect(table.filter((r) => r.biometric).map((r) => `${r.method} ${r.path}`).sort()).toEqual([...BIOMETRIC].sort());
    const registered = app.routes.filter((r) => r.method !== "ALL" && r.path.startsWith("/v1/orgs/:orgId"))
      .map((r) => `${r.method} ${r.path.slice("/v1/orgs/:orgId".length) || "/"}`);
    expect(registered.sort()).toEqual(Object.keys(MATRIX).sort());
  });

  it("refuses every route without a token, except the public ones", async () => {
    const open = [
      "register", "verify-email", "login", "login/biometric", "login/recovery", "password/forgot", "password/reset", "refresh", "logout", "invitations/register",
    ].map((path) => `POST /v1/auth/${path}`);
    open.push("GET /health", "POST /api/v2/public/breach-demo");
    const routes = app.routes.filter((r) => r.method !== "ALL");
    expect(routes.length).toBeGreaterThan(25);
    for (const { method, path } of routes) {
      if (open.includes(`${method} ${path}`)) continue;
      const response = await app.request(path.replace(/:\w+/g, randomUUID()), {
        method, headers: { origin: ORIGIN, "x-test-ip": "10.0.0.1" },
      });
      expect([`${method} ${path}`, response.status]).toEqual([`${method} ${path}`, 401]);
    }
  });

  it("gives Owner, Admin, Auditor and Member exactly the matrix", async () => {
    const c = await company();
    const people = { owner: c.boss, admin: c.admin, auditor: c.auditor, member: c.member };
    for (const role of EVERYONE) {
      const refused = [];
      for (const request of calls) {
        const { status, body } = await call(people[role].browser, c.path, request);
        if (status === 403) {
          expect(body.error.code).toBe("forbidden");
          refused.push(request.key);
        }
      }
      expect([role, refused]).toEqual([role, Object.keys(MATRIX).filter((key) => !MATRIX[key]!.includes(role))]);
    }
  });

  it("gives a member without any role nothing but their own empty permission list", async () => {
    const c = await company();
    await owner.query("delete from membership_roles where membership_id = $1", [c.member.membershipId]);
    for (const request of calls) {
      expect((await call(c.member.browser, c.path, request)).status).toBe(request.key === "GET /me/permissions" ? 200 : 403);
    }
  });
});

describe("reaching into another company", () => {
  let a: Company;
  let b: Company;
  beforeAll(async () => { [a, b] = await Promise.all([company(), company()]); });

  it("looks the same as a company that does not exist, on every route", async () => {
    const before = await events(b.id);
    for (const request of calls) {
      const real = await call(a.boss.browser, b.path, request);
      const made = await call(a.boss.browser, `/orgs/${randomUUID()}`, request);
      expect([request.key, real.status, real.body]).toEqual([request.key, 404, made.body]);
    }
    expect(await events(b.id)).toEqual(before);
    expect(await denials(a.id)).toContain("wrong_company");
  });

  it("cannot reach the other company's members, roles or invitations through its own path", async () => {
    const invited = await b.boss.browser.post(`${b.path}/invitations`, { email: randomEmail(), roleId: b.roles.member });
    const by = a.boss.browser;
    const target = b.member.membershipId;
    const attempts = (membershipId: string, roleId: string, invitationId: string) => [
      () => setRoles(by, a, membershipId, a.roles.member),
      () => setRoles(by, a, a.member.membershipId, roleId),
      () => setStatus(by, a, membershipId, "suspended"),
      () => remove(by, a, membershipId),
      () => by.post(`${a.path}/transfer-ownership`, { membershipId }),
      () => by.post(`${a.path}/invitations`, { email: randomEmail(), roleId }),
      () => by.send("DELETE", `${a.path}/invitations/${invitationId}`),
    ];
    const real = attempts(target, b.roles.member, invited.body.id);
    const made = attempts(randomUUID(), randomUUID(), randomUUID());
    for (let i = 0; i < real.length; i++) {
      const [x, y] = [await real[i]!(), await made[i]!()];
      expect([i, x.status, x.body]).toEqual([i, 404, y.body]);
    }
    expect((await remove(by, a, "not-an-id")).body).toEqual((await remove(by, a, target)).body);
    expect((await by.get("/orgs/not-an-id")).status).toBe(404);
    expect(await rolesOf(target)).toEqual(["Member"]);
    expect((await b.member.browser.get(`${b.path}/me/permissions`)).status).toBe(200);
    expect((await b.boss.browser.get(`${b.path}/invitations`)).body.invitations).toHaveLength(1);
  });

  it("lists only its own people, and paging with a foreign id reveals nothing", async () => {
    const list = async (query = "") => (await a.boss.browser.get(`${a.path}/members${query}`)).body.members;
    const mine = new Set((await list()).map((m: { id: string }) => m.id));
    expect(mine).toEqual(new Set([a.boss, a.admin, a.admin2, a.auditor, a.member].map((m) => m.membershipId)));
    for (const m of await list(`?after=${b.boss.membershipId}`)) expect(mine).toContain(m.id);
    expect(await list(`?search=${b.member.email}`)).toEqual([]);
  });

  it("does not say whether an invited address has an account elsewhere", async () => {
    const invite = (email: string) => a.boss.browser.post(`${a.path}/invitations`, { email, roleId: a.roles.member });
    const [known, unknown] = [await invite(b.member.email), await invite(randomEmail())];
    expect(known.status).toBe(201);
    expect(Object.keys(known.body)).toEqual(Object.keys(unknown.body));
  });
});

describe("raising one's own or others' power", () => {
  let c: Company;
  beforeEach(async () => { c = await company(); });

  it("stops an Admin promoting themselves, a friend or anyone else to Owner or Admin", async () => {
    const by = c.admin.browser;
    for (const [id, role] of [
      [c.admin.membershipId, c.roles.owner], [c.member.membershipId, c.roles.owner], [c.member.membershipId, c.roles.admin],
      [c.admin.membershipId, c.roles.member],
    ] as const) {
      expect((await setRoles(by, c, id, role)).status).toBe(403);
    }
    // One role per person, so a second one cannot ride along with a harmless first.
    expect((await setRoles(by, c, c.member.membershipId, c.roles.member, c.roles.owner)).status).toBe(400);
    for (const role of [c.roles.owner, c.roles.admin]) {
      expect((await by.post(`${c.path}/invitations`, { email: randomEmail(), roleId: role })).status).toBe(403);
    }
    expect(await rolesOf(c.admin.membershipId)).toEqual(["Admin"]);
    expect(await rolesOf(c.member.membershipId)).toEqual(["Member"]);
    expect(await denials(c.id)).toEqual([
      "role_not_below_actor", "role_not_below_actor", "role_not_below_actor", "target_not_below_actor",
      "role_not_below_actor", "role_not_below_actor",
    ].map((reason, i) => (i === 0 ? "target_not_below_actor" : reason)));
  });

  it("stops an Admin acting on an Owner or another Admin", async () => {
    for (const target of [c.boss, c.admin2]) {
      for (const attempt of [
        () => setRoles(c.admin.browser, c, target.membershipId, c.roles.member),
        () => setStatus(c.admin.browser, c, target.membershipId, "suspended"),
        () => remove(c.admin.browser, c, target.membershipId),
      ]) expect((await attempt()).status).toBe(403);
      expect((await target.browser.get(`${c.path}/me/permissions`)).status).toBe(200);
    }
    expect((await setRoles(c.admin.browser, c, c.member.membershipId, c.roles.auditor)).status).toBe(204);
  });

  it("stops custom roles being combined into something as strong as the actor", async () => {
    const custom = async (name: string, condition: string) => {
      const { rows } = await owner.query("insert into roles (organization_id, name) values ($1, $2) returning id", [c.id, name]);
      await owner.query(`insert into role_permissions select $1, $2, key from permissions where ${condition}`, [c.id, rows[0].id]);
      return rows[0].id as string;
    };
    const left = await custom("Left", "key like 'members.%'");
    const right = await custom("Right", "key not like 'members.%' and key <> 'org.manage'");
    const settings = await custom("Settings", "key = 'org.manage'");
    expect((await setRoles(c.admin.browser, c, c.member.membershipId, left)).status).toBe(204);
    expect((await setRoles(c.admin.browser, c, c.member.membershipId, left, right)).status).toBe(400);
    expect((await setRoles(c.admin.browser, c, c.member.membershipId, settings)).status).toBe(403);

    // org.manage alone does not let a non-Owner hand over the company.
    await setRoles(c.boss.browser, c, c.member.membershipId, settings);
    const transfer = await c.member.browser.post(`${c.path}/transfer-ownership`, { membershipId: c.member.membershipId });
    expect(transfer.status).toBe(403);
    expect((await denials(c.id)).at(-1)).toBe("not_an_owner");
  });

  it("checks rights again inside the change, not only in the route guard", async () => {
    const orgs = createOrganizationService({ db, isLeaked, appOrigin: ORIGIN, mailer: { send: async () => {} } });
    const claims = { userId: c.member.userId, sessionId: randomUUID(), organizationId: c.id };
    const info = { ip: "10.0.0.1", userAgent: null, requestId: "test" };
    // Without any role the target ranks below everyone, so only the permission check can refuse.
    await owner.query("delete from membership_roles where membership_id = $1", [c.auditor.membershipId]);
    await expect(orgs.remove(claims, c.auditor.membershipId, info)).rejects.toMatchObject({ status: 403 });
    await expect(orgs.setRoles({ ...claims, userId: randomUUID() }, c.member.membershipId, [c.roles.owner], info))
      .rejects.toMatchObject({ status: 404 });
  });

  it("ranks by permissions", () => {
    const power = (isOwner: boolean, ...permissions: Permission[]) => ({ isOwner, permissions: new Set(permissions) });
    const admin = power(false, "org.read", "roles.assign");
    expect(outranks(power(true), power(true))).toBe(true);
    expect(outranks(admin, power(true))).toBe(false);
    expect(outranks(admin, admin)).toBe(false);
    expect(outranks(admin, power(false, "org.read"))).toBe(true);
    expect(outranks(admin, power(false, "audit.read"))).toBe(false);
    expect(outranks(power(false), power(false))).toBe(false);
  });
});

describe("the last Owner", () => {
  let c: Company;
  beforeEach(async () => { c = await company(); });

  it("cannot be demoted, suspended or removed, even by themselves", async () => {
    const { browser, membershipId } = c.boss;
    for (const attempt of [
      () => setRoles(browser, c, membershipId, c.roles.admin),
      () => setStatus(browser, c, membershipId, "suspended"),
      () => remove(browser, c, membershipId),
    ]) expect(await attempt()).toMatchObject({ status: 409, body: { error: { code: "last_owner" } } });
    expect(await rolesOf(membershipId)).toEqual(["Owner"]);
    expect(await denials(c.id)).toEqual(["last_owner", "last_owner", "last_owner"]);
  });

  it("does not count a suspended Owner as a second one", async () => {
    await setRoles(c.boss.browser, c, c.admin.membershipId, c.roles.owner);
    await setStatus(c.boss.browser, c, c.admin.membershipId, "suspended");
    expect((await remove(c.boss.browser, c, c.boss.membershipId)).status).toBe(409);
  });

  it("survives two Owners removing each other at the same moment", async () => {
    await setRoles(c.boss.browser, c, c.admin.membershipId, c.roles.owner);
    const results = await Promise.all([
      setRoles(c.boss.browser, c, c.admin.membershipId, c.roles.member),
      setRoles(c.admin.browser, c, c.boss.membershipId, c.roles.member),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([204, 403]);
    const owners = [await rolesOf(c.boss.membershipId), await rolesOf(c.admin.membershipId)].flat().filter((r) => r === "Owner");
    expect(owners).toHaveLength(1);
  });

  it("is protected by the database itself against bugs and manual SQL", async () => {
    for (const statement of [
      "delete from membership_roles where membership_id = $1",
      "update memberships set status = 'suspended' where id = $1",
      "delete from memberships where id = $1",
    ]) await expect(owner.query(statement, [c.boss.membershipId])).rejects.toMatchObject({ code: "23000" });

    // Two connections, each removing a different Owner: the second must wait, then fail.
    await setRoles(c.boss.browser, c, c.admin.membershipId, c.roles.owner);
    const results = await Promise.allSettled([c.boss, c.admin].map((person) =>
      owner.query("delete from memberships where id = $1", [person.membershipId])));
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
  });

  it("can hand over ownership and becomes an Admin", async () => {
    const transfer = (by: Browser, membershipId: string) => by.post(`${c.path}/transfer-ownership`, { membershipId });
    expect((await transfer(c.admin.browser, c.admin.membershipId)).status).toBe(403);
    expect((await transfer(c.boss.browser, c.boss.membershipId)).status).toBe(409);
    expect((await transfer(c.boss.browser, c.member.membershipId)).status).toBe(204);
    expect(await rolesOf(c.boss.membershipId)).toEqual(["Admin"]);
    expect(await rolesOf(c.member.membershipId)).toEqual(["Owner"]);
    expect((await transfer(c.boss.browser, c.boss.membershipId)).status).toBe(403);
  });
});

describe("the password step-up", () => {
  let c: Company;
  beforeEach(async () => { c = await company(); });
  const attempt = () => setRoles(c.boss.browser, c, c.member.membershipId, c.roles.auditor);
  const refused = { status: 403, body: { error: { code: "step_up_required" } } };

  it("is needed on every dangerous route, and a refusal is logged", async () => {
    c.boss.browser.stepUpToken = "";
    for (const request of calls.filter(({ key }) => STEP_UP.includes(key))) {
      expect(await call(c.boss.browser, c.path, request)).toMatchObject(refused);
    }
    expect(await denials(c.id)).toEqual(STEP_UP.map(() => "step_up_required"));
    await c.boss.browser.stepUp();
    expect((await attempt()).status).toBe(204);
  });

  it("is not enough where the device must confirm as well", async () => {
    c.boss.browser.biometricToken = "";
    for (const token of ["", c.boss.browser.stepUpToken, c.admin.browser.biometricToken]) {
      c.boss.browser.biometricToken = token;
      for (const request of calls.filter(({ key }) => BIOMETRIC.includes(key))) {
        expect(await call(c.boss.browser, c.path, request)).toMatchObject({ status: 403, body: { error: { code: "biometric_required" } } });
      }
    }
  });

  it("cannot be bypassed with another kind of token, user, session, company or an expired one", async () => {
    const { browser, userId, email } = c.boss;
    const phone = new Browser();
    await phone.login(email);
    await phone.stepUp();
    const [, payload] = browser.accessToken.split(".");
    const { sid } = JSON.parse(Buffer.from(payload!, "base64url").toString());
    const claims = { userId, sessionId: sid, organizationId: c.id };
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() - 6 * 60_000 });
    const expired = await signStepUpToken(jwtKey, claims).finally(() => vi.useRealTimers());

    for (const [kind, token] of Object.entries({
      "access token": browser.accessToken,
      "other session": phone.stepUpToken,
      "other user": c.admin.browser.stepUpToken,
      "other company": await signStepUpToken(jwtKey, { ...claims, organizationId: randomUUID() }),
      "wrong key": await signStepUpToken(new Uint8Array(32), claims),
      expired,
    })) {
      browser.stepUpToken = token;
      expect({ kind, ...(await attempt()) }).toMatchObject({ kind, ...refused });
    }
    browser.stepUpToken = await signStepUpToken(jwtKey, claims);
    expect((await attempt()).status).toBe(204);
    // Nor does it work the other way round.
    browser.accessToken = browser.stepUpToken;
    expect((await browser.get("/auth/me")).status).toBe(401);
  });

  it("does not carry over to another company after a switch", async () => {
    const other = await company();
    await addMember(other.id, c.boss.userId);
    await owner.query(
      `insert into membership_roles (organization_id, membership_id, role_id)
       select organization_id, id, $3 from memberships where organization_id = $1 and user_id = $2`,
      [other.id, c.boss.userId, other.roles.owner]);
    await c.boss.browser.post("/auth/switch-organization", { organizationId: other.id });
    expect(await remove(c.boss.browser, other, other.member.membershipId)).toMatchObject(refused);
  });

  it("does not let a stolen access token guess the password", async () => {
    const thief = new Browser();
    thief.accessToken = c.boss.browser.accessToken;
    await passTime(c.boss.email, "1 hour");
    for (let i = 0; i < 5; i++) expect((await thief.stepUp("wrong")).status).toBe(403);
    expect((await thief.stepUp(PASSWORD)).status).toBe(429);
    const failures = await events(c.id, "auth.step_up_failed");
    expect(failures).toHaveLength(5);
    expect(failures[4]).toMatchObject({ severity: "warning", changes: { locked_for_seconds: 60 } });
  });
});

describe("the kill-switch", () => {
  let c: Company;
  beforeEach(async () => { c = await company(); });

  it.each(["removed", "suspended"] as const)("signs a %s member out of the company on every device at once", async (how) => {
    const phone = new Browser();
    await phone.login(c.member.email);
    const result = how === "removed"
      ? await remove(c.admin.browser, c, c.member.membershipId)
      : await setStatus(c.admin.browser, c, c.member.membershipId, "suspended");
    expect(result.status).toBe(204);
    for (const browser of [c.member.browser, phone]) {
      expect((await browser.get(`${c.path}/me/permissions`)).status).toBe(401);
      expect((await browser.post("/auth/refresh")).status).toBe(401);
    }
    const { rows } = await owner.query(
      "select count(*)::int as open from sessions where user_id = $1 and revoked_at is null", [c.member.userId]);
    expect(rows[0].open).toBe(0);
    expect(await events(c.id, `members.${how}`)).toEqual([expect.objectContaining({
      actor_user_id: c.admin.userId, severity: "warning",
      changes: expect.objectContaining({ user_id: c.member.userId, sessions_revoked: 2 }),
    })]);
    // Signing in again works, but does not lead back into the company.
    await phone.login(c.member.email);
    expect(phone.organizationId).toBeNull();
    expect((await phone.post("/auth/switch-organization", { organizationId: c.id })).status).toBe(404);
  });

  it("leaves sessions in other companies alone, but their old tokens for this one are dead", async () => {
    const other = await company();
    await addMember(other.id, c.member.userId);
    const oldToken = c.member.browser.accessToken;
    await c.member.browser.post("/auth/switch-organization", { organizationId: other.id });
    await remove(c.admin.browser, c, c.member.membershipId);
    expect((await c.member.browser.get(`${other.path}/me/permissions`)).status).toBe(200);
    c.member.browser.accessToken = oldToken;
    expect((await c.member.browser.get(`${c.path}/me/permissions`)).status).toBe(404);
  });

  it("takes effect on power at once when an Admin is demoted", async () => {
    await setRoles(c.boss.browser, c, c.admin.membershipId, c.roles.member);
    expect((await remove(c.admin.browser, c, c.member.membershipId)).status).toBe(403);
  });

  it("cancels invites the person sent, so they leave no way back in", async () => {
    const email = randomEmail();
    await c.admin.browser.post(`${c.path}/invitations`, { email, roleId: c.roles.auditor });
    await remove(c.boss.browser, c, c.admin.membershipId);
    const joining = await new Browser().post("/auth/invitations/register", {
      token: tokenFrom(mailTo(email)[0]), name: "Backdoor", password: PASSWORD,
    });
    expect(joining).toMatchObject({ status: 400, body: { error: { code: "invalid_link" } } });
  });

  it("lets a suspended member back only when reactivated", async () => {
    await setStatus(c.admin.browser, c, c.member.membershipId, "suspended");
    const again = await c.admin.browser.post(`${c.path}/invitations`, { email: c.member.email, roleId: c.roles.auditor });
    expect(again).toMatchObject({ status: 409, body: { error: { code: "already_member" } } });
    expect((await setStatus(c.admin.browser, c, c.member.membershipId, "active")).status).toBe(204);
    expect((await c.member.browser.login(c.member.email)).body.organizationId).toBe(c.id);
  });
});

describe("invitations", () => {
  let c: Company;
  let outsider: Awaited<ReturnType<typeof signUp>>;
  beforeEach(async () => { [c, outsider] = await Promise.all([company(), signUp()]); });
  const invite = (email: string, role: SystemRole = "member", by = c.boss.browser) =>
    by.post(`${c.path}/invitations`, { email, roleId: c.roles[role] });
  const accept = (by: Browser, token: string) => by.post("/auth/invitations/accept", { token });

  it("lets an existing user join once, with the invited role", async () => {
    await invite(outsider.email.toUpperCase(), "auditor");
    const token = tokenFrom(mailTo(outsider.email).at(-1));
    expect((await accept(outsider.browser, token)).body).toEqual({ organizationId: c.id, name: "Acme" });
    await outsider.browser.post("/auth/switch-organization", { organizationId: c.id });
    expect((await outsider.browser.get(`${c.path}/me/permissions`)).body.permissions).toContain("audit.read");
    expect((await accept(outsider.browser, token)).status).toBe(400);
  });

  it("is only for the invited address", async () => {
    const email = randomEmail();
    await invite(email);
    const token = tokenFrom(mailTo(email)[0]);
    expect(await accept(outsider.browser, token)).toMatchObject({ status: 403, body: { error: { code: "wrong_account" } } });
    expect(await denials(outsider.organizationId)).toEqual(["invitation_for_someone_else"]);
    const joined = await new Browser().post("/auth/invitations/register", { token, name: "N", password: PASSWORD });
    expect(joined.status).toBe(201);
  });

  it("does not let the link replace the password of an existing account", async () => {
    await invite(outsider.email);
    const token = tokenFrom(mailTo(outsider.email).at(-1));
    const taken = await new Browser().post("/auth/invitations/register", { token, name: "X", password: "Another long password 3" });
    expect(taken).toMatchObject({ status: 409, body: { error: { code: "account_exists" } } });
    expect((await new Browser().login(outsider.email)).status).toBe(200);
    expect((await accept(outsider.browser, token)).status).toBe(200);
  });

  it("stops working when cancelled, replaced or expired", async () => {
    const first = await invite(outsider.email);
    await invite(outsider.email);
    const [one, two] = mailTo(outsider.email).slice(-2).map(tokenFrom) as [string, string];
    expect((await accept(outsider.browser, one)).status).toBe(400);
    const { invitations } = (await c.boss.browser.get(`${c.path}/invitations`)).body;
    expect(invitations).toHaveLength(1);
    expect(invitations[0].id).not.toBe(first.body.id);
    expect((await c.boss.browser.send("DELETE", `${c.path}/invitations/${invitations[0].id}`)).status).toBe(204);
    expect((await accept(outsider.browser, two)).status).toBe(400);

    await invite(outsider.email);
    await owner.query("update invitations set expires_at = now() where organization_id = $1", [c.id]);
    expect((await accept(outsider.browser, tokenFrom(mailTo(outsider.email).at(-1)))).status).toBe(400);
  });

  it("does not let an Admin cancel or replace an invite for a role they could not give", async () => {
    const { body } = await invite(outsider.email, "admin");
    expect((await c.admin.browser.send("DELETE", `${c.path}/invitations/${body.id}`)).status).toBe(403);
    expect((await invite(outsider.email, "member", c.admin.browser)).status).toBe(403);
    expect((await accept(outsider.browser, tokenFrom(mailTo(outsider.email).at(-1)))).status).toBe(200);
  });
});

describe("company management", () => {
  it("creates a second company, owned by its creator and separate from the first", async () => {
    const a = await signUp("First");
    const created = await a.browser.post("/orgs", { name: "Second" });
    expect(created).toMatchObject({ status: 201, body: { name: "Second" } });
    const path = `/orgs/${created.body.id}`;
    expect((await a.browser.get(path)).status).toBe(404);
    await a.browser.post("/auth/switch-organization", { organizationId: created.body.id });
    expect((await a.browser.send("PATCH", path, { name: "Renamed" })).body.name).toBe("Renamed");
    expect((await events(created.body.id)).map((e) => e.action)).toEqual([
      "org.created", "auth.organization_switched", "org.updated",
    ]);
  });

  it("pages and searches members", async () => {
    const c = await company();
    const get = async (query: string) => (await c.auditor.browser.get(`${c.path}/members?${query}`)).body;
    const seen: string[] = [];
    let after = "";
    do {
      const page = await get(`limit=2${after && `&after=${after}`}`);
      seen.push(...page.members.map((m: { id: string }) => m.id));
      after = page.next ?? "";
    } while (after);
    expect(new Set(seen).size).toBe(5);
    expect(seen).toHaveLength(5);
    expect((await get("search=AUDIT")).members).toEqual([expect.objectContaining({
      id: c.auditor.membershipId, email: c.auditor.email, status: "active", roles: [{ id: c.roles.auditor, name: "Auditor" }],
    })]);
    expect((await get("search=%25")).members).toEqual([]);
  });

  it("rejects unknown fields, bad values and duplicate roles", async () => {
    const c = await company();
    const b = c.boss.browser;
    for (const result of [
      await b.send("PATCH", c.path, { name: "X", status: "closed" }),
      await b.send("PATCH", c.path, { name: "" }),
      await setStatus(b, c, c.member.membershipId, "owner"),
      await setRoles(b, c, c.member.membershipId),
      await setRoles(b, c, c.member.membershipId, c.roles.member, c.roles.member),
      await b.post(`${c.path}/invitations`, { email: "nope", roleId: c.roles.member }),
      await b.get(`${c.path}/members?limit=1000`),
      await b.get(`${c.path}/members?organizationId=${randomUUID()}`),
    ]) expect(result).toMatchObject({ status: 400, body: { error: { code: "invalid_request" } } });
  });
});

describe("the audit trail", () => {
  it("records who changed whose role, from what to what, in a chain that verifies", async () => {
    const c = await company();
    await setRoles(c.boss.browser, c, c.member.membershipId, c.roles.auditor);
    expect(await events(c.id, "members.roles_changed")).toEqual([expect.objectContaining({
      actor_user_id: c.boss.userId, target_id: c.member.membershipId, severity: "warning",
      changes: { roles: { from: ["Member"], to: ["Auditor"] }, invitations_cancelled: 0 },
    })]);
    expect((await events(c.id, "members.invited"))).toHaveLength(4);
    expect((await events(c.id, "members.joined"))).toHaveLength(4);
    expect((await withContext(db, { organizationId: c.id }, verifyAuditChain)).valid).toBe(true);
  });

  it("cannot be flooded by refused requests, and allowed ones keep working", async () => {
    const c = await company();
    const statuses = [];
    for (let i = 0; i < 103; i++) statuses.push((await c.member.browser.get(`${c.path}/roles`)).status);
    expect(statuses).toEqual([...Array(100).fill(403), 429, 429, 429]);
    expect(await denials(c.id)).toHaveLength(100);
    expect((await c.member.browser.get(`${c.path}/members`)).status).toBe(200);
  });
});

it("keeps access tokens at 15 minutes", async () => {
  const token = await signAccessToken(jwtKey, { userId: randomUUID(), sessionId: randomUUID(), organizationId: null });
  const { iat, exp } = JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString());
  expect(exp - iat).toBe(ACCESS_TOKEN_LIFETIME_SECONDS);
});
