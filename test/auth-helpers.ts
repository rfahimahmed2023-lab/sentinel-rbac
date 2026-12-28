import { randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join as joinPath } from "node:path";
import { sql } from "drizzle-orm";
import { createFileAnchorStore } from "../src/anchor/file-store.js";
import { createAnchorService } from "../src/anchor/service.js";
import { createAuditService } from "../src/audit/service.js";
import { signBiometricToken, verifyAccessToken } from "../src/auth/access-token.js";
import { createAuthService } from "../src/auth/service.js";
import { createControlPlane } from "../src/control-plane/routes.js";
import { type AppOptions, createApp } from "../src/http/app.js";
import type { Mail } from "../src/mail.js";
import { createOrganizationService } from "../src/orgs/service.js";
import { db, owner } from "./helpers.js";

export const ORIGIN = "https://dashboard.example";
export const PASSWORD = "Correct-Horse7-Battery-Staple";
export const jwtKey = randomBytes(32);

export const anchorKey = randomBytes(32);
export const anchorFile = joinPath(mkdtempSync(joinPath(tmpdir(), "sentinel-")), "anchors.log");
export const anchorStore = createFileAnchorStore({ path: anchorFile, key: anchorKey });
export const anchors = createAnchorService({ db, store: anchorStore, key: anchorKey });

/** Stands in for Have I Been Pwned, so tests need no network. */
export const LEAKED_PASSWORD = "Leaked password 1, long enough";
export const isLeaked = async (password: string) => (password === LEAKED_PASSWORD ? "leaked" as const : "clear" as const);

const outbox: Mail[] = [];
export function buildApp(minimumResponseMs: number, changes: Partial<AppOptions> = {}, { guardDemo = false } = {}) {
  const shared = { db, isLeaked, appOrigin: ORIGIN, mailer: { send: async (mail: Mail) => { outbox.push(mail); } } };
  const auth = createAuthService({ ...shared, jwtKey, minimumResponseMs, guardDemo });
  const orgs = createOrganizationService(shared);
  const audit = createAuditService({ db, anchors });
  return createApp({
    auth, orgs, audit, controlPlane: createControlPlane({ db, auth }), appOrigin: ORIGIN, clientIp: (c) => c.req.header("x-test-ip")!,
    ping: () => db.execute(sql`select 1`), ...changes,
  });
}
export const app = buildApp(0);

export const mailTo = (email: string) => outbox.filter((mail) => mail.to === email);
export const tokenFrom = (mail: Mail | undefined) => /#token=([\w-]+)/.exec(mail?.text ?? "")![1]!;

export const randomIp = () => `10.${[...randomBytes(3)].join(".")}`;
export const randomEmail = () => `${randomUUID()}@example.com`;

/** A browser: one address, one cookie jar, one access token in memory. */
export class Browser {
  accessToken = "";
  refreshToken = "";
  organizationId = "";
  stepUpToken = "";
  biometricToken = "";
  setCookie = "";
  constructor(readonly ip = randomIp(), readonly target = app) {}

  async send(method: string, path: string, json?: unknown, headers: Record<string, string> = {}) {
    const response = await this.target.request(path.startsWith("/api/") ? path : `/v1${path}`, {
      method,
      headers: {
        origin: ORIGIN, "x-test-ip": this.ip, "content-type": "application/json",
        ...(this.accessToken && { authorization: `Bearer ${this.accessToken}` }),
        ...(this.refreshToken && { cookie: `__Secure-sentinel_refresh=${this.refreshToken}` }),
        ...(this.stepUpToken && { "x-step-up-token": this.stepUpToken }),
        ...(this.biometricToken && { "x-biometric-token": this.biometricToken }),
        ...headers,
      },
      ...(json !== undefined && { body: JSON.stringify(json) }),
    });
    const text = await response.text();
    const result = { status: response.status, headers: response.headers, body: text ? JSON.parse(text) : null };
    const cookie = response.headers.get("set-cookie");
    if (cookie) {
      this.setCookie = cookie;
      this.refreshToken = /sentinel_refresh=([^;]*)/.exec(cookie)![1]!;
    }
    if (result.body?.accessToken) {
      this.accessToken = result.body.accessToken;
      this.organizationId = result.body.organizationId;
    }
    return result;
  }
  post = (path: string, json?: unknown, headers?: Record<string, string>) => this.send("POST", path, json, headers);
  /** Enters the password again and keeps the proof for later requests. */
  async stepUp(password = PASSWORD) {
    const result = await this.post("/auth/step-up", { password });
    this.stepUpToken = result.body.stepUpToken ?? "";
    return result;
  }
  /** Stands in for Touch ID, whose own checks are in biometric-attacks.test.ts. */
  async touch() {
    this.biometricToken = await signBiometricToken(jwtKey, (await verifyAccessToken(jwtKey, this.accessToken))!);
  }
  get = (path: string) => this.send("GET", path);
  login = (email: string, password = PASSWORD) => this.post("/auth/login", { email, password });
}

/** Signs up through the real endpoints and confirms the emailed link. */
export async function signUp(organizationName = "Acme", email = randomEmail()) {
  const browser = new Browser();
  await browser.post("/auth/register", { email, name: "Test", password: PASSWORD, organizationName });
  const result = await browser.post("/auth/verify-email", { token: tokenFrom(mailTo(email)[0]), password: PASSWORD });
  if (result.status !== 200) throw new Error(`sign-up failed: ${JSON.stringify(result.body)}`);
  const { rows } = await owner.query("select id from users where email = $1", [email]);
  return { email, browser, userId: rows[0].id as string, organizationId: browser.organizationId };
}

export async function addMember(organizationId: string, userId: string) {
  await owner.query("insert into memberships (organization_id, user_id) values ($1, $2)", [organizationId, userId]);
}

export type SystemRole = "owner" | "admin" | "auditor" | "member";

export async function roleId(organizationId: string, role: SystemRole): Promise<string> {
  const { rows } = await owner.query(
    "select id from roles where organization_id = $1 and system_role = $2", [organizationId, role]);
  return rows[0].id;
}

/** Adds a signed-in member through the real invite endpoints. `by` must have stepped up. */
export async function join(by: Browser, role: SystemRole, email = randomEmail()) {
  const { organizationId } = by;
  const invited = await by.post(`/orgs/${organizationId}/invitations`, { email, roleId: await roleId(organizationId, role) });
  if (invited.status !== 201) throw new Error(`invite failed: ${JSON.stringify(invited.body)}`);
  const browser = new Browser();
  await browser.post("/auth/invitations/register", { token: tokenFrom(mailTo(email)[0]), name: role, password: PASSWORD });
  await browser.login(email);
  if (browser.organizationId !== organizationId) throw new Error("joining failed");
  const { rows } = await owner.query(
    "select m.id, m.user_id from memberships m join users u on u.id = m.user_id where u.email = $1", [email]);
  return { browser, email, membershipId: rows[0].id as string, userId: rows[0].user_id as string };
}

/** Audit events in one company's chain, or in the no-company chain, oldest first. */
export async function events(organizationId: string | null, action?: string) {
  const { rows } = await owner.query(
    `select action, outcome, severity, actor_type, actor_user_id, session_id, target_id, changes, host(ip) as ip
     from audit_events where organization_id is not distinct from $1 and ($2::text is null or action = $2) order by sequence`,
    [organizationId, action ?? null]);
  return rows;
}

/** Moves a user's sign-in history into the past, as if the time had gone by. */
export async function passTime(email: string, interval: string) {
  await owner.query("update login_attempts set created_at = created_at - $2::interval where email = $1", [email, interval]);
  await owner.query("update users set password_changed_at = password_changed_at - $2::interval where email = $1", [email, interval]);
}
