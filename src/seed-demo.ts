/**
 * Fills a demo company through the real API, for "Explore Live Demo" on the start page. Its password is public, so
 * demo-access.ts decides where it may run. Running it again restores the demo accounts and their places, and adds what
 * is missing: people, and examples in every part of the workspace that has none.
 */
import { randomBytes } from "node:crypto";
import { eq, inArray, sql } from "drizzle-orm";
import { createAnchorService } from "./anchor/service.js";
import { createAuditService } from "./audit/service.js";
import { hashPassword } from "./auth/password.js";
import { createAuthService } from "./auth/service.js";
import { loadConfig } from "./config.js";
import { createControlPlane } from "./control-plane/routes.js";
import { connect, withContext } from "./db/client.js";
import { memberships, users } from "./db/schema/index.js";
import { demoAccess } from "./demo-access.js";
import { createApp } from "./http/app.js";
import type { Mail } from "./mail.js";
import { createOrganizationService } from "./orgs/service.js";
import { anchorStoreFor } from "./wiring.js";

/** One account for each role, all with the public password. web/.env.development holds the same addresses and password, for the role switcher. */
const OWNER = { email: "fahim@heimdall.example", name: "Fahim Ahmed Rafi" };
/** Where "Explore Live Demo" begins. */
const VISITOR = { email: "demo@heimdall.example", name: "Demo Visitor" };
const PASSWORD = "Heimdall!Demo2026";
const PEOPLE = [
  { email: "tomas@heimdall.example", name: "Tomás Okafor", role: "admin", place: { department: "engineering", workspaceTier: "admin" } },
  { ...VISITOR, role: "auditor" },
  { email: "ines@heimdall.example", name: "Inês Carvalho", role: "member" },
  { email: "dev@heimdall.example", name: "Dev Raman", role: "member", place: { department: "engineering", workspaceTier: "member" } },
  { email: "yuki@heimdall.example", name: "Yuki Tanaka", role: "member" },
  // Policy exceptions need two members of Leadership.
  { email: "freya@heimdall.example", name: "Freya Lindqvist", role: "member", place: { department: "executive", workspaceTier: "leadership" } },
  { email: "sofia@heimdall.example", name: "Sofia Marchetti", role: "member", place: { department: "hr", workspaceTier: "dept_admin" } },
  { email: "marcus@heimdall.example", name: "Marcus Webb", role: "member", place: { department: "finance", workspaceTier: "dept_admin" } },
  { email: "priya@heimdall.example", name: "Priya Nair", role: "member", place: { department: "it", workspaceTier: "dept_admin" } },
];
/** The personas of the v2 workspace, listed in docs/V2_API_CONTRACT.md. */
const PERSONAS = PEOPLE.flatMap(({ place, ...person }) => (place ? [{ ...person, place }] : []));
/** The Owner that earlier versions of this file made. */
const FORMER_OWNER_EMAIL = "astrid@heimdall.example";

const config = loadConfig();
const access = demoAccess(process.env as { DATABASE_URL: string });
/** The accounts of the role switcher. On a public server nobody knows the passwords of the others. */
const OPEN = [OWNER.email, VISITOR.email, ...PERSONAS.map(({ email }) => email)];
const secret = `Aa1!${randomBytes(24).toString("base64url")}`;
const passwordOf = (email: string) => (access === "local" || OPEN.includes(email) ? PASSWORD : secret);

const { db, close } = await connect(config.DATABASE_URL);
const inbox = new Map<string, string>();
const shared = {
  db, appOrigin: config.APP_ORIGIN, isLeaked: async () => "clear" as const,
  mailer: { send: async ({ to, text }: Mail) => { inbox.set(to, /#token=([\w-]+)/.exec(text)?.[1] ?? ""); } },
};
const anchors = createAnchorService({ db, store: anchorStoreFor(config), key: config.ANCHOR_SECRET });
const auth = createAuthService({ ...shared, jwtKey: config.JWT_SECRET, minimumResponseMs: 0 });
const app = createApp({
  auth, controlPlane: createControlPlane({ db, auth }),
  orgs: createOrganizationService(shared), audit: createAuditService({ db, anchors }),
  appOrigin: config.APP_ORIGIN, clientIp: (c) => c.req.header("x-demo-ip")!, ping: () => db.execute(sql`select 1`),
});

/** One person at one address. */
function browser(ip: string, userAgent: string) {
  const headers: Record<string, string> = { origin: config.APP_ORIGIN, "content-type": "application/json", "user-agent": userAgent, "x-demo-ip": ip };
  return async function send<T>(method: string, path: string, body?: unknown, expected = true): Promise<T> {
    const response = await app.request(path.startsWith("/api/") ? path : `/v1${path}`, { method, headers, ...(body !== undefined && { body: JSON.stringify(body) }) });
    const text = await response.text();
    if (expected && !response.ok) throw new Error(`${method} ${path} answered ${response.status}: ${text}`);
    const answer = text ? JSON.parse(text) : {};
    if (answer.accessToken) headers.authorization = `Bearer ${answer.accessToken}`;
    if (answer.stepUpToken) headers["x-step-up-token"] = answer.stepUpToken;
    return answer as T;
  };
}
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
const PHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1";

const WHO = `These accounts have the password ${PASSWORD}: ${OPEN.join(", ")}. ${access === "local"
  ? "On this machine they can do everything their role allows."
  : "On a public server they can look but not change anything. Nobody knows the passwords of the other accounts."}`;

type Send = ReturnType<typeof browser>;
const signIn = async (email: string) => {
  const send = browser("203.0.113.7", MAC);
  const { accessToken } = await send<{ accessToken?: string }>("POST", "/auth/login", { email, password: passwordOf(email) });
  if (accessToken) await send("POST", "/auth/step-up", { password: passwordOf(email) });
  return accessToken ? send : undefined;
};

/** Through the real invitation, also for someone whose account is already there. */
async function invite(owner: Send, company: string, roleId: string, { email, name }: { email: string; name: string }) {
  await owner("POST", `${company}/invitations`, { email, roleId });
  const token = inbox.get(email);
  const [known] = await db.select({ id: users.id }).from(users).where(eq(users.email, email));
  if (known) await (await signIn(email))!("POST", "/auth/invitations/accept", { token });
  else await browser("198.51.100.80", PHONE)("POST", "/auth/invitations/register", { token, name, password: passwordOf(email) });
}

/** The v2 workspace: everyone in their place, and something to look at in every part of it. */
async function workspace() {
  const V2 = "/api/v2";
  const owner = await signIn(OWNER.email);
  // Only somebody holding the device could sign in here, so this is left to them.
  if (!owner) return console.log("The Owner has a device registered for sign-in, so the examples of the v2 workspace were left as they are.");
  const { activeOrganizationId } = await owner<{ activeOrganizationId: string }>("GET", "/auth/me");
  const company = `/orgs/${activeOrganizationId}`;
  const { roles } = await owner<{ roles: { id: string; systemRole: string }[] }>("GET", `${company}/roles`);

  type Colleague = { membershipId: string; email: string; department: string; workspaceTier: string; offboardedAt: string | null };
  const colleagues = async () => (await owner<{ members: Colleague[] }>("GET", `${V2}/ems/members?limit=100`)).members;
  // Everyone gets their own name back, and on a public server nobody keeps a photo that a visitor chose.
  await withContext(db, { organizationId: activeOrganizationId, workspaceTier: "leadership" }, (tx) =>
    tx.update(memberships).set({ name: null, ...(access === "public" && { avatarUrl: null }) })
      .where(inArray(memberships.userId, tx.select({ id: users.id }).from(users).where(inArray(users.email, [OWNER, ...PEOPLE].map(({ email }) => email))))));
  const before = await colleagues();
  for (const persona of PERSONAS) {
    const found = before.find(({ email }) => email === persona.email);
    // Offboarding cannot be undone, so someone who tried it on a persona gets a new membership for them.
    if (found?.offboardedAt) await owner("DELETE", `${company}/members/${found.membershipId}`);
    if (!found || found.offboardedAt) await invite(owner, company, roles.find(({ systemRole }) => systemRole === persona.role)!.id, persona);
  }
  const now = await colleagues();
  for (const { email, place } of PERSONAS) {
    const { membershipId, department, workspaceTier } = now.find((colleague) => colleague.email === email)!;
    if (department !== place.department || workspaceTier !== place.workspaceTier) await owner("PATCH", `${V2}/ems/members/${membershipId}/placement`, place);
  }

  const as = async (name: string) => (await signIn(`${name}@heimdall.example`))!;
  const [dev, tomas, sofia, marcus, priya] = [await as("dev"), await as("tomas"), await as("sofia"), await as("marcus"), await as("priya")];
  const idOf = (name: string) => now.find(({ email }) => email.startsWith(name))!.membershipId;
  const empty = async (path: string) => Object.values(await owner<Record<string, unknown[]>>("GET", `${V2}${path}`))[0]!.length === 0;
  const soon = (days: number) => new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();

  if (await empty("/ems/work-items")) {
    const work = `${V2}/ems/work-items`;
    await tomas("POST", work, { title: "Move the tracking service to the new cluster", description: "Zero downtime. Harbour 4 goes last.", assigneeMembershipId: idOf("dev"), dueAt: soon(6) });
    const { id } = await tomas<{ id: string }>("POST", work, { title: "Review the customs API client", assigneeMembershipId: idOf("dev"), dueAt: soon(2) });
    await dev("PATCH", `${work}/${id}`, { status: "in_progress" });
    await dev("POST", work, { scope: "personal", title: "Prepare notes for the year-end review" });
    await sofia("POST", work, { title: "Schedule the January onboarding", assigneeMembershipId: idOf("sofia"), dueAt: soon(9) });
    await marcus("POST", work, { title: "Close the December books", assigneeMembershipId: idOf("marcus"), dueAt: soon(5) });
    await priya("POST", work, { title: "Rotate the VPN certificates", assigneeMembershipId: idOf("priya"), dueAt: soon(3) });
  }
  if (await empty("/ems/approvals")) {
    const approvals = `${V2}/ems/approvals`;
    const { id } = await dev<{ id: string }>("POST", approvals, { kind: "timecard", details: { periodStart: "2026-12-14", periodEnd: "2026-12-20", hours: 38.5 } });
    await tomas("POST", `${approvals}/${id}/decide`, { decision: "approve" });
    await dev("POST", approvals, { kind: "expense", amountCents: 18_400, details: { purpose: "Train to the Rotterdam terminal" } });
    await dev("POST", approvals, { kind: "project_access", details: { project: "Harbour 4 migration", reason: "Joining the team in January" } });
  }
  for (const [silo, send, list] of [
    ["hr", sofia, [["Compensation review 2026", { status: "final", employees: 42 }], ["Parental leave: open cases", { cases: 3 }]]],
    ["finance", marcus, [["Freight margin, Q4", { currency: "EUR", margin_percent: 11.4 }], ["Outstanding invoices", { count: 17, total_eur: 284_500 }]]],
    ["it", priya, [["Break-glass account inventory", { accounts: 4, last_checked: "2026-12-01" }], ["Laptop fleet", { devices: 57, encrypted: true }]]],
  ] as const) {
    if (!(await empty(`/departments/${silo}/records`))) continue;
    for (const [title, data] of list) await send("POST", `${V2}/departments/${silo}/records`, { title, data });
  }
  if (await empty("/jit/requests")) {
    await dev("POST", `${V2}/jit/requests`, { targetDepartment: "finance", durationMinutes: 240, reason: "Match the cloud invoices with the cluster migration" });
  }
  if (await empty("/ems/policy-exceptions")) {
    await owner("POST", `${V2}/ems/policy-exceptions`, {
      ruleId: "department.cross_department", targetDepartment: "finance", justification: "The external auditors read the ledger for one week", expiresAt: soon(14),
    });
  }
  // A real one: the proxy refuses this and opens the incident by itself.
  if (await empty("/soc/incidents")) await dev("GET", `${V2}/departments/hr/records`, undefined, false);
}

async function seed() {
  const [visitor] = await db.select({ id: users.id }).from(users).where(eq(users.email, VISITOR.email));
  if (visitor) {
    await db.update(users).set(OWNER).where(eq(users.email, FORMER_OWNER_EMAIL));
    // An earlier version of this file or a visitor may have set another password.
    for (const { email } of [OWNER, ...PEOPLE]) {
      await db.update(users).set({ passwordHash: await hashPassword(passwordOf(email)) }).where(eq(users.email, email));
    }
    return console.log(`The demo company was already there, and its accounts are restored. ${WHO}`);
  }

  const owner = browser("203.0.113.7", MAC);
  await owner("POST", "/auth/register", { ...OWNER, password: passwordOf(OWNER.email), organizationName: "Bifrost Freight" });
  const { organizationId } = await owner<{ organizationId: string }>("POST", "/auth/verify-email", { token: inbox.get(OWNER.email), password: passwordOf(OWNER.email) });
  await owner("POST", "/auth/step-up", { password: passwordOf(OWNER.email) });
  const company = `/orgs/${organizationId}`;
  const { roles } = await owner<{ roles: { id: string; systemRole: string }[] }>("GET", `${company}/roles`);
  const role = (name: string) => roles.find(({ systemRole }) => systemRole === name)!.id;

  for (const { email, name, role: held } of PEOPLE) {
    await owner("POST", `${company}/invitations`, { email, roleId: role(held) });
    await browser("198.51.100.80", PHONE)("POST", "/auth/invitations/register", { token: inbox.get(email), name, password: passwordOf(email) });
  }
  const { members } = await owner<{ members: { id: string; email: string }[] }>("GET", `${company}/members`);
  const member = (name: string) => `${company}/members/${members.find(({ email }) => email.startsWith(name))!.id}`;

  // A little history, so that the log has something to look at.
  await owner("PUT", `${member("ines")}/roles`, { roleIds: [role("auditor")] });
  await owner("PATCH", member("yuki"), { status: "suspended" });
  const dev = browser("192.0.2.146", PHONE);
  await dev("POST", "/auth/login", { email: "dev@heimdall.example", password: "not the password" }, false);
  await dev("POST", "/auth/login", { email: "dev@heimdall.example", password: passwordOf("dev@heimdall.example") });
  await dev("GET", `${company}/audit-events`, undefined, false);
  await owner("POST", `${company}/audit-events/anchor`);
  await owner("POST", `${company}/audit-events/verify`);
  console.log(`The demo company is ready. ${WHO}`);
}

await seed().then(workspace).finally(close);
