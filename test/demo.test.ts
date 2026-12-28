/** The shared demo accounts on a public server. Everyone knows their password, so what they may do is decided here. */
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import { guardsDemo, loadConfig } from "../src/config.js";
import { isDemoEmail, maskVisitor } from "../src/demo-access.js";
import { withoutDemo } from "../src/wiring.js";
import { Browser, buildApp, events, join, mailTo, ORIGIN, PASSWORD, randomIp, roleId, signUp, type SystemRole } from "./auth-helpers.js";
import { owner } from "./helpers.js";

const ROLES = ["owner", "admin", "auditor", "member"] as const;
const guarded = buildApp(0, {}, { guardDemo: true });
const demoEmail = () => `${randomUUID()}@heimdall.example`;
const CHROME = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";

let organizationId: string;
let memberIds: string[];
const emails = {} as Record<SystemRole, string>;

/** Like the seed: the company is filled without the guard, and visitors then meet a server that has it. */
beforeAll(async () => {
  emails.owner = demoEmail();
  const company = await signUp("Demo", emails.owner);
  organizationId = company.organizationId;
  await company.browser.stepUp();
  memberIds = [];
  for (const role of ["admin", "auditor", "member"] as const) {
    emails[role] = demoEmail();
    memberIds.push((await join(company.browser, role, emails[role])).membershipId);
  }
  await company.browser.post(`/orgs/${organizationId}/invitations`, { email: "open@example.com", roleId: await roleId(organizationId, "member") });
});

async function visit(role: SystemRole, ip = randomIp()) {
  const browser = new Browser(ip, guarded);
  expect((await browser.login(emails[role])).status).toBe(200);
  return browser;
}
/** Everything a request could change. Signing in, looking around and being refused must leave it as it is. */
async function snapshot() {
  const { rows } = await owner.query(`
    select (select jsonb_agg(to_jsonb(u) order by u.id) from users u where u.email like '%@heimdall.example') as users,
           (select jsonb_agg(to_jsonb(o)) from organizations o where o.id = $1) as company,
           (select count(*)::int from organizations) as companies,
           (select jsonb_agg(to_jsonb(m) order by m.id) from memberships m where m.organization_id = $1) as members,
           (select jsonb_agg(to_jsonb(r) order by r.membership_id) from membership_roles r where r.organization_id = $1) as roles,
           (select jsonb_agg(to_jsonb(i) order by i.id) from invitations i where i.organization_id = $1) as invitations`, [organizationId]);
  return rows[0];
}

describe("a demo account", () => {
  /** Every route of the API that is not a GET, so a route added later is refused as well, or fails here. */
  const routes = [...new Set(guarded.routes.filter(({ method, path }) => !["GET", "ALL"].includes(method) && !path.endsWith("*"))
    .map(({ method, path }) => `${method} ${path}`))].sort();
  const WITHOUT_ACCOUNT = ["register", "verify-email", "login", "login/biometric", "login/recovery", "password/forgot", "password/reset", "refresh", "logout", "invitations/register"]
    .map((path) => `POST /v1/auth/${path}`).concat("POST /api/v2/public/breach-demo");
  const ALLOWED = ["POST /api/v2/control-plane/simulate", "POST /v1/auth/step-up", "POST /v1/auth/switch-organization",
    ...["verify", "anchor", "export"].map((path) => `POST /v1/orgs/:orgId/audit-events/${path}`)];

  it.each(ROLES)("as %s cannot change anything on any route, whatever the body says", async (role) => {
    const refused = routes.filter((route) => ![...WITHOUT_ACCOUNT, ...ALLOWED].includes(route));
    expect(refused).toHaveLength(39);
    const browser = await visit(role);
    await browser.stepUp();
    const before = await snapshot();
    const body = {
      name: "Defaced", currentPassword: PASSWORD, newPassword: "Another-Horse7-Battery", avatarUrl: `data:image/png;base64,${"A".repeat(80)}`,
      token: "x".repeat(43), status: "suspended", membershipId: memberIds[1], roleIds: [await roleId(organizationId, "member")],
      email: "victim@example.com", roleId: await roleId(organizationId, "member"),
    };
    for (const route of refused) {
      const [method, pattern] = route.split(" ") as [string, string];
      const path = pattern.replace("/v1", "").replace(":orgId", organizationId).replace(":department", "hr").replace(/:(id|membershipId)/, memberIds[2]!);
      const { status, body: answer } = await browser.send(method, path, body);
      // A role that lacks the permission hears that first, so "Test Unauthorized Action" shows the real check.
      expect([route, status, answer.error.code]).toEqual([route, 403, expect.stringMatching(role === "owner" || !path.startsWith("/orgs/") ? /^demo_account$/ : /^(demo_account|forbidden)$/)]);
    }
    expect(await snapshot()).toEqual(before);
    expect(mailTo("victim@example.com")).toHaveLength(0);
  });

  it("has its refusals in the audit log, without any text of the visitor's own", async () => {
    const browser = await visit("owner");
    await browser.send("DELETE", "/auth/sessions/read-this-everyone");
    const logged = (await events(organizationId, "access.denied")).at(-1);
    expect(logged).toMatchObject({ outcome: "denied", severity: "warning", ip: null, changes: { reason: "demo_account", method: "DELETE", path: "/v1/auth/sessions/:id" } });
    expect(JSON.stringify(await events(organizationId))).not.toContain("read-this");
  });

  it.each([["owner", 200], ["admin", 200], ["auditor", 200], ["member", 403]] as const)("as %s can still check, anchor and export the log: %i", async (role, status) => {
    const browser = await visit(role);
    expect((await browser.stepUp()).status).toBe(200);
    const log = `/orgs/${organizationId}/audit-events`;
    expect((await browser.post(`${log}/verify`)).status).toBe(status);
    expect((await browser.post(`${log}/anchor`)).status).toBe(status);
    expect((await browser.post(`${log}/export`, { format: "json" })).status).toBe(status);
  });

  it("still needs the password for an export", async () => {
    const { status, body } = await (await visit("owner")).post(`/orgs/${organizationId}/audit-events/export`, { format: "json" });
    expect([status, body.error.code]).toEqual([403, "step_up_required"]);
  });

  it("can end its own visit and nobody else's", async () => {
    const [mine, other] = [await visit("auditor"), await visit("auditor")];
    const [session, ...more] = (await mine.get("/auth/sessions")).body.sessions;
    expect(more).toEqual([]);
    expect(session).toMatchObject({ current: true, ip: null });
    expect((await other.send("DELETE", `/auth/sessions/${session.id}`)).body.error.code).toBe("demo_account");
    expect((await mine.get("/auth/me")).status).toBe(200);
    expect((await mine.send("DELETE", `/auth/sessions/${session.id}`)).status).toBe(204);
    expect((await mine.get("/auth/me")).status).toBe(401);
    expect((await other.get("/auth/me")).status).toBe(200);
  });

  it("tells the dashboard that it is one, and other accounts hear nothing about it", async () => {
    const browser = await visit("owner");
    expect((await browser.post("/auth/refresh")).body.demo).toBe(true);
    expect((await browser.post("/auth/switch-organization", { organizationId })).body.demo).toBe(true);
    const { email } = await signUp();
    const real = new Browser(randomIp(), guarded);
    expect((await real.login(email)).body).not.toHaveProperty("demo");
    expect((await real.post("/auth/refresh")).body).not.toHaveProperty("demo");
  });

  it("is free on a developer's machine", async () => {
    const browser = new Browser();
    expect((await browser.login(emails.owner)).body).not.toHaveProperty("demo");
    expect((await browser.send("PATCH", `/orgs/${organizationId}`, { name: "Renamed" })).status).toBe(200);
  });
});

describe("the visitors of the demo", () => {
  it("leave no address and no text of their own where others can read it", async () => {
    const ip = "198.18.7.77";
    const { rows: [{ last }] } = await owner.query("select max(sequence)::int as last from audit_events where organization_id = $1", [organizationId]);
    const agent = { "user-agent": `Hello everyone, visit evil.example ${CHROME}` };
    const browser = new Browser(ip, guarded);
    await browser.post("/auth/login", { email: emails.owner, password: "wrong" }, agent);
    await browser.post("/auth/password/forgot", { email: emails.owner }, agent);
    await browser.post("/auth/login", { email: emails.owner, password: PASSWORD }, agent);
    await browser.post("/auth/step-up", { password: "wrong" }, agent);
    await browser.post("/auth/step-up", { password: PASSWORD }, agent);
    await browser.post("/auth/refresh", undefined, agent);
    const used = browser.refreshToken;
    await browser.post("/auth/switch-organization", { organizationId }, agent);
    for (const path of ["verify", "anchor"]) await browser.post(`/orgs/${organizationId}/audit-events/${path}`, undefined, agent);
    await browser.send("PATCH", `/orgs/${organizationId}`, { name: "x" }, agent);
    await browser.send("GET", `/orgs/${randomUUID()}`, undefined, agent);
    await browser.post("/auth/refresh", undefined, agent);
    await browser.post("/auth/logout", undefined, agent);
    const thief = new Browser(ip, guarded);
    await thief.post("/auth/login", { email: emails.owner, password: PASSWORD }, agent);
    const first = thief.refreshToken;
    await thief.post("/auth/refresh", undefined, agent);
    thief.refreshToken = first;
    await thief.post("/auth/refresh", undefined, agent);
    expect(used).not.toBe("");

    const { rows } = await owner.query("select action, ip, user_agent from audit_events where organization_id = $1 and sequence > $2 order by sequence", [organizationId, last]);
    expect(new Set(rows.map(({ action }) => action))).toEqual(new Set([
      "auth.login_failed", "auth.password_reset_requested", "auth.login_succeeded", "auth.step_up_failed", "auth.step_up_succeeded", "auth.token_refreshed",
      "auth.organization_switched", "audit.chain_verified", "audit.anchored", "access.denied", "auth.logged_out", "auth.refresh_token_reused",
    ]));
    for (const row of rows) expect(row).toEqual({ action: row.action, ip: null, user_agent: "Mac OS X Chrome/140 Safari/537" });
    const { rows: devices } = await owner.query("select distinct s.ip, s.user_agent from sessions s join users u on u.id = s.user_id where u.email = $1 and s.user_agent like '%Chrome%'", [emails.owner]);
    expect(devices).toEqual([{ ip: null, user_agent: "Mac OS X Chrome/140 Safari/537" }]);
    // The chain holds with the masked events in it, because the address was never part of them.
    expect((await (await visit("auditor")).post(`/orgs/${organizationId}/audit-events/verify`)).body.valid).toBe(true);
  });

  it("have their address in the log everywhere else", async () => {
    const { email, organizationId: company } = await signUp();
    const browser = new Browser("198.18.7.78", guarded);
    await browser.login(email);
    expect((await events(company)).at(-1)).toMatchObject({ action: "auth.login_succeeded", ip: "198.18.7.78" });
    expect((await browser.get("/auth/sessions")).body.sessions).toEqual(expect.arrayContaining([expect.objectContaining({ ip: "198.18.7.78", current: true })]));
  });

  it("cannot lock the account for each other with wrong passwords", async () => {
    const vandal = new Browser(randomIp(), guarded);
    for (let i = 0; i < 12; i++) expect((await vandal.login(emails.member, "wrong")).status).toBe(401);
    await visit("member");
    // One address still gets only so many tries.
    for (let i = 12; i < 50; i++) await vandal.login(emails.member, "wrong");
    expect((await vandal.login(emails.member)).status).toBe(429);
    await visit("member");
  });

  it("use up limits only for their own address", async () => {
    const crowd = await visit("auditor", "198.18.8.1");
    for (let i = 0; i < 100; i++) await crowd.send("PATCH", `/orgs/${organizationId}`, {});
    expect((await crowd.send("PATCH", `/orgs/${organizationId}`, {})).status).toBe(429);
    expect((await (await visit("auditor", "198.18.8.2")).send("PATCH", `/orgs/${organizationId}`, {})).status).toBe(403);
  });
});

describe("the rules around the demo", () => {
  it("apply to the reserved address only", () => {
    expect(isDemoEmail("demo@heimdall.example")).toBe(true);
    for (const email of ["demo@heimdall.example.com", "demo@heimdall.fahimrafi.dev", "demo@xheimdall.example", "demo@example.com"]) expect(isDemoEmail(email)).toBe(false);
  });

  it("keep only the kind of device", () => {
    const seen = (userAgent: string | null) => maskVisitor({ ip: "198.18.0.1", requestId: "r", userAgent });
    expect(seen(CHROME)).toEqual({ ip: "198.18.0.1", requestId: "r", masked: true, userAgent: "Mac OS X Chrome/140 Safari/537" });
    expect(seen("buy at evil.example").userAgent).toBeNull();
    expect(seen(null).userAgent).toBeNull();
  });

  it("send no email to a demo account, because no mailbox exists there", async () => {
    const sent: string[] = [];
    const mailer = withoutDemo({ send: async ({ to }) => { sent.push(to); } });
    for (const to of ["demo@heimdall.example", "real@example.com"]) await mailer.send({ to, subject: "s", text: "t" });
    expect(sent).toEqual(["real@example.com"]);
  });

  it("are always on for a public server, and only on request on one's own machine", () => {
    const base = { DATABASE_URL: "postgres://a@localhost/b", JWT_SECRET: "a".repeat(44), ANCHOR_SECRET: "b".repeat(44) };
    const guards = (env: Record<string, string>) => guardsDemo(loadConfig({ ...base, ...env }));
    expect(guards({ APP_ORIGIN: "http://localhost:5173" })).toBe(false);
    expect(guards({ APP_ORIGIN: "http://localhost:5173", GUARD_DEMO: "true" })).toBe(true);
    expect(guards({ APP_ORIGIN: ORIGIN })).toBe(true);
    expect(guards({
      APP_ORIGIN: ORIGIN, NODE_ENV: "production", ANCHOR_STORE: "s3", ANCHOR_S3_BUCKET: "b", MAIL_TRANSPORT: "resend", MAIL_FROM: "a@b.example", RESEND_API_KEY: "k",
    })).toBe(true);
    expect(() => guards({ APP_ORIGIN: "http://localhost:5173", GUARD_DEMO: "false" })).toThrow(/GUARD_DEMO/);
  });
});
