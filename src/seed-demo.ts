/**
 * Fills a demo company through the real API, for "Explore Live Demo" on the start page. Its password is public, so
 * demo-access.ts decides where it may run. Running it again restores the demo accounts.
 */
import { randomBytes } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { createAnchorService } from "./anchor/service.js";
import { createAuditService } from "./audit/service.js";
import { hashPassword } from "./auth/password.js";
import { createAuthService } from "./auth/service.js";
import { loadConfig } from "./config.js";
import { createControlPlane } from "./control-plane/routes.js";
import { connect } from "./db/client.js";
import { users } from "./db/schema/index.js";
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
  { email: "tomas@heimdall.example", name: "Tomás Okafor", role: "admin" },
  { ...VISITOR, role: "auditor" },
  { email: "ines@heimdall.example", name: "Inês Carvalho", role: "member" },
  { email: "dev@heimdall.example", name: "Dev Raman", role: "member" },
  { email: "yuki@heimdall.example", name: "Yuki Tanaka", role: "member" },
];
/** The Owner that earlier versions of this file made. */
const FORMER_OWNER_EMAIL = "astrid@heimdall.example";

const config = loadConfig();
const access = demoAccess(process.env as { DATABASE_URL: string });
/** The accounts of the role switcher. On a public server nobody knows the passwords of the others. */
const OPEN = [OWNER.email, VISITOR.email, "tomas@heimdall.example", "dev@heimdall.example"];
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
    const response = await app.request(`/v1${path}`, { method, headers, ...(body !== undefined && { body: JSON.stringify(body) }) });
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

async function seed() {
  const [visitor] = await db.select({ id: users.id }).from(users).where(eq(users.email, VISITOR.email));
  if (visitor) {
    await db.update(users).set(OWNER).where(eq(users.email, FORMER_OWNER_EMAIL));
    // An earlier version of this file or a visitor may have set another password, and a visitor another photo.
    for (const { email } of [OWNER, ...PEOPLE]) {
      await db.update(users).set({ passwordHash: await hashPassword(passwordOf(email)), ...(access === "public" && { avatarUrl: null }) }).where(eq(users.email, email));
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

await seed().finally(close);
