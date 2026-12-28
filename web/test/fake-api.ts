import { vi } from "vitest";
import type { AuditEvent, Member, Permission, SystemRole } from "../src/api/types";
import { PERMISSIONS } from "../src/api/types";

export const PASSWORD = "Correct-Horse7-Battery";
export const COMPANY = { id: "11111111-1111-4111-8111-111111111111", name: "Northwind", slug: "northwind-1" };
export const OTHER = { id: "22222222-2222-4222-8222-222222222222", name: "Contoso", slug: "contoso-1" };

/** The backend's own matrix (drizzle/0002_security.sql). */
export const GRANTS: Record<SystemRole, Permission[]> = {
  owner: [...PERMISSIONS],
  admin: PERMISSIONS.filter((p) => p !== "org.manage"),
  auditor: ["org.read", "members.read", "roles.read", "audit.read", "audit.export"],
  member: ["org.read", "members.read"],
};
const ROLES = (Object.keys(GRANTS) as SystemRole[]).map((name) => (
  { id: `role-${name}`, name: name[0]!.toUpperCase() + name.slice(1), description: null, systemRole: name, permissions: GRANTS[name] }));
const holding = (name: SystemRole) => [{ id: `role-${name}`, name: ROLES.find((r) => r.systemRole === name)!.name }];

const person = (id: string, name: string, role: SystemRole, status: Member["status"] = "active"): Member => (
  { id: `m-${id}`, userId: id, name, email: `${id}@example.com`, avatarUrl: null, status, joinedAt: "2026-12-01T10:00:00Z", roles: holding(role) });

export const event = (sequence: number, more: Partial<AuditEvent> = {}): AuditEvent => ({
  sequence, id: `e-${sequence}`, createdAt: "2026-12-20T10:00:00.000000Z", severity: "info", action: "auth.login_succeeded", outcome: "success",
  actorType: "user", actorId: "me", sessionId: null, targetType: null, targetId: null, changes: {}, ip: "10.0.0.1", userAgent: "Firefox/1",
  requestId: "r", previousHash: String(sequence - 1).padStart(64, "0"), hash: String(sequence).padStart(64, "0"), ...more,
});

export interface Call { method: string; path: string; headers: Headers; body: Record<string, unknown> | undefined; init: RequestInit }
type Answer = { status?: number; body?: unknown; headers?: Record<string, string> };
export const refusal = (status: number, code: string, message = "Refused.", headers = {}): Answer => ({ status, body: { error: { code, message } }, headers });

/** The four accounts of the demo company. A sign-in as one of them changes who the server answers. */
export const DEMO = (Object.keys(GRANTS) as SystemRole[]).map((role) => ({ role, id: `demo-${role}`, name: `Demo ${role}`, email: `demo-${role}@example.com` }));

/** Stands in for the backend behind fetch, with its tokens, one-use refresh cookie and step-up rule. */
export function fakeApi({ role = "owner" as SystemRole, signedIn = true, guardDemo = false } = {}) {
  let me = { role, id: "me", name: "Me Myself", email: "me@example.com" };
  const calls: Call[] = [];
  const overrides = new Map<string, (call: Call) => Answer | undefined>();
  let cookie = signedIn;
  let issued = 0;
  let live = new Map<string, typeof me>();
  let organizationId = COMPANY.id;
  const events = [event(3, { action: "members.removed", severity: "warning" }), event(2), event(1)];
  const members = [person("me", "Me Myself", role), person("ann", "Ann Admin", "admin"), person("max", "Max Member", "member"), person("sue", "Sue Suspended", "member", "suspended")];

  const token = () => {
    const accessToken = `access-${++issued}`;
    live.set(accessToken, me);
    return { body: { accessToken, expiresIn: 900, organizationId, ...(guardDemo && me.id.startsWith("demo-") && { demo: true }) } };
  };
  const steppedUp = (call: Call) => (call.headers.get("X-Step-Up-Token") === "step-up-secret" ? undefined : refusal(403, "step_up_required"));
  const org = () => `/v1/orgs/${organizationId}`;

  function answer(call: Call): Answer {
    const { method, path, body } = call;
    const key = `${method} ${path.split("?")[0]!.replace(org(), "")}`;
    const custom = overrides.get(key)?.(call);
    if (custom) return custom;
    if (path === "/health") return { body: { status: "ok" } };
    if (key === "POST /v1/auth/refresh") return cookie ? token() : refusal(401, "not_signed_in");
    if (key === "POST /v1/auth/login") {
      if (body?.password !== PASSWORD) return refusal(401, "invalid_credentials", "The email or password is incorrect.");
      cookie = true;
      me = DEMO.find(({ email }) => email === body.email) ?? { role, id: "me", name: "Me Myself", email: "me@example.com" };
      return token();
    }
    if (key === "POST /v1/auth/logout") { cookie = false; return { status: 204 }; }
    if (/register|forgot|reset/.test(key)) return { status: 202, body: {} };
    const caller = live.get(call.headers.get("Authorization")?.replace("Bearer ", "") ?? "");
    if (!caller) return refusal(401, "not_signed_in");
    if (key === "POST /invitations" && !GRANTS[caller.role].includes("members.invite")) {
      events.unshift(event(events[0]!.sequence + 1, { action: "access.denied", severity: "warning", outcome: "denied", actorId: caller.id, createdAt: new Date().toISOString(), changes: { permission: "members.invite", reason: "missing_permission" } }));
      return refusal(403, "forbidden");
    }
    switch (key) {
      case "GET /v1/auth/me": return { body: { user: { id: caller.id, email: caller.email, name: caller.id === "me" ? members[0]!.name : caller.name, avatarUrl: members[0]!.avatarUrl }, organizations: [COMPANY, OTHER], activeOrganizationId: organizationId } };
      case "POST /v1/auth/step-up": return body?.password === PASSWORD ? { body: { stepUpToken: "step-up-secret", expiresIn: 300 } } : refusal(403, "wrong_password", "The password is incorrect.");
      case "POST /v1/auth/switch-organization": organizationId = body!.organizationId as string; return token();
      case "DELETE /v1/auth/me/avatar": return { status: 204 };
      case "GET /v1/auth/sessions": return { body: { sessions: [
        { id: "s1", ip: "10.0.0.1", userAgent: "Mozilla/5.0 (Macintosh; Mac OS X) Chrome/140", createdAt: "2026-12-20T10:00:00Z", lastSeenAt: "2026-12-20T10:00:00Z", current: true },
        { id: "s2", ip: "10.0.0.2", userAgent: "Mozilla/5.0 (iPhone) Safari/600", createdAt: "2026-12-20T10:00:00Z", lastSeenAt: "2026-12-20T10:00:00Z", current: false }] } };
      case "GET /me/permissions": return { body: { permissions: GRANTS[caller.role] } };
      case "GET /roles": return { body: { roles: ROLES } };
      case "GET /members": return { body: { members, next: null } };
      case "GET /invitations": return { body: { invitations: [] } };
      case "GET /audit-events": {
        const action = new URLSearchParams(path.split("?")[1]).get("action");
        return { body: { events: events.filter((e) => !action || e.action === action), next: null } };
      }
      case "POST /audit-events/verify": return { body: { valid: true, verifiedCount: 3, headHash: "a", anchor: { status: "matched", sequence: 3, anchoredAt: "2026-12-20T10:00:00Z" } } };
      case "POST /audit-events/export": return steppedUp(call) ?? { body: "[]", headers: { "X-Event-Count": "3" } };
      case "POST /invitations": return steppedUp(call) ?? { status: 201, body: {} };
    }
    const governed = /^PATCH \/api\/v2\/ems\/members\/(.+)\/identity$/.exec(key);
    if (governed) return { body: Object.assign(members.find(({ id }) => id === governed[1])!, body) };
    if (/^(PUT|PATCH|DELETE) \/members\//.test(key)) return steppedUp(call) ?? { status: 204 };
    if (/^DELETE \/v1\/auth\/sessions\//.test(key)) return { status: 204 };
    return refusal(404, "not_found");
  }

  vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit = {}) => {
    const call: Call = {
      method: init.method ?? "GET", path: url.replace("http://api.test", ""), headers: new Headers(init.headers), init,
      body: init.body ? JSON.parse(init.body as string) as Record<string, unknown> : undefined,
    };
    calls.push(call);
    await Promise.resolve();
    const { status = 200, body, headers = {} } = answer(call);
    return new Response(body === undefined ? null : JSON.stringify(body), { status, headers });
  }));
  return {
    calls, events, members,
    sent: (method: string, end: string) => calls.filter((call) => call.method === method && call.path.split("?")[0]!.endsWith(end)),
    on: (key: string, handler: (call: Call) => Answer | undefined) => overrides.set(key, handler),
    expireAccessTokens: () => { live = new Map(); },
    endSession: () => { live = new Map(); cookie = false; },
  };
}
