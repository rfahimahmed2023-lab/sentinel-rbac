/** The v2 workspace, the breach sandbox and the sounds. */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_EXPENSE_LIMIT_CENTS, evaluate, type PolicyAction, type PolicyInput } from "../../src/control-plane/pdp";
import type { Approval, Colleague, Department, Incident, JitRequest, SystemRole, WorkspaceTier } from "../src/api/types";
import { DEPARTMENTS, TIERS } from "../src/api/types";
import { demoPeople } from "../src/lib/demo";
import { CUES, cue } from "../src/lib/sound";
import { ADMIN_LIMIT_CENTS, standingOf } from "../src/lib/standing";
import { fakeApi, GRANTS, OTHER, PASSWORD, refusal } from "./fake-api";
import { open } from "./render";

const NOW = () => new Date().toISOString();
const inMinutes = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
const colleague = (id: string, department: Department, workspaceTier: WorkspaceTier, more: Partial<Colleague> = {}): Colleague => ({
  membershipId: `m-${id}`, userId: id, name: `${id[0]!.toUpperCase()}${id.slice(1)} Person`, email: `${id}@example.com`, department, workspaceTier, status: "active", offboardedAt: null, isMe: id === "me", ...more,
});
const ref = (id: string) => ({ membershipId: `m-${id}`, name: `${id[0]!.toUpperCase()}${id.slice(1)} Person` });
const incident = (id: string, by: string, more: Partial<Incident> = {}): Incident => ({
  id, status: "open", severity: "high", summary: "it dept_admin reached for hr without a grant.", resolutionNote: null, resolvedAt: null, createdAt: NOW(), updatedAt: NOW(),
  evidenceHash: "a".repeat(64), evidenceIntact: true, auditEvent: { id: "e", sequence: 7, action: "access.denied", createdAt: NOW(), hash: "a".repeat(64), previousHash: "b".repeat(64) },
  policyDecision: { id: `d-${id}`, decision: "DENY", ruleId: "department.cross_department", actorUserId: by, actorName: `${by} name`, actorDepartment: "it", targetDepartment: "hr", resourcePath: "/api/v2/departments/hr/records", latencyUs: 900, reason: "x" }, ...more,
});
const grant = (by: string, more: Partial<JitRequest> = {}): JitRequest => ({
  id: `j-${by}`, status: "pending", targetDepartment: "finance", reason: "Match the invoices", durationMinutes: 60, requester: ref(by), approver: null, createdAt: NOW(), decidedAt: null, revokedAt: null, expiresAt: null, ...more,
});
const expense = (id: string, by: string, amountCents: number): Approval => ({ id, kind: "expense", amountCents, details: { purpose: "Train" }, department: "engineering", status: "pending", requester: ref(by), approver: null, createdAt: NOW(), decidedAt: null });

/** A signed-in person with a place, and the rest of the v2 API answering with nothing. */
function placed(department: Department, tier: WorkspaceTier, { role = "member" as SystemRole, ...answers }: { role?: SystemRole; jit?: JitRequest[]; approvals?: Approval[]; incidents?: Incident[]; people?: Colleague[] } = {}) {
  const server = fakeApi({ role });
  const give = (path: string, body: unknown) => server.on(`GET /api/v2${path}`, () => ({ body }));
  give("/ems/members", { members: [colleague("me", department, tier), ...(answers.people ?? [])], next: null });
  give("/jit/requests", { requests: answers.jit ?? [] });
  give("/ems/approvals", { approvals: answers.approvals ?? [] });
  give("/ems/work-items", { workItems: [] });
  give("/ems/desk/status", { clockedIn: false, current: null, recent: [] });
  give("/soc/incidents", { incidents: answers.incidents ?? [] });
  give("/soc/posture", { activeDeskSessions: 3, activeJitGrants: 1, incidents: { open: 2, investigating: 0, contained: 0, resolved: 0 }, decisions24h: { allow: 90, deny: 10, p50LatencyUs: 840, p95LatencyUs: 2400 }, chain: { sequence: 12, headHash: "a".repeat(64), headVerified: true, lastFullCheck: null } });
  give("/control-plane/decisions", { decisions: [] });
  for (const of of DEPARTMENTS) give(`/departments/${of}/records`, { records: [{ id: `r-${of}`, department: of, title: `${of} ledger`, data: { total: 5 }, createdBy: null, createdAt: NOW(), updatedAt: NOW() }] });
  const asked = (part: string) => server.calls.filter(({ path }) => path.startsWith("/api/v2") && path.includes(part));
  return { server, asked, changes: () => server.calls.filter(({ method, path }) => method !== "GET" && path.startsWith("/api/v2")).map(({ method, path }) => `${method} ${path}`) };
}

describe("what the page offers", () => {
  /** Against the decision point of the server itself, for every person there can be. */
  it("is exactly what the server would allow", () => {
    expect(ADMIN_LIMIT_CENTS).toBe(ADMIN_EXPENSE_LIMIT_CENTS);
    for (const department of DEPARTMENTS) for (const tier of TIERS) for (const role of ["member", "auditor"] as const) {
      const standing = standingOf(colleague("me", department, tier), new Set(GRANTS[role]));
      const allows = (action: PolicyAction, more: Partial<PolicyInput> = {}) => evaluate({
        actor: { userId: "me", tokenVersion: 1 }, membership: { id: "m-me", status: "active", offboardedAt: null, tokenVersion: 1, department, workspaceTier: tier },
        liveSessionValid: true, targetDepartment: null, action, activeJitGrant: false, hasRecentStepUp: true, isAuditor: role === "auditor", ...more,
      }).decision === "ALLOW";
      const who = `${department} ${tier} ${role}`;
      for (const of of DEPARTMENTS) {
        expect([who, of, standing.reads(of), standing.writes(of)]).toEqual([who, of, allows("records.read", { targetDepartment: of }), allows("records.write", { targetDepartment: of })]);
        for (const by of ["me", "ann"]) {
          for (const cents of [100, ADMIN_LIMIT_CENTS, ADMIN_LIMIT_CENTS + 1]) {
            expect([who, of, by, cents, standing.decides({ ...expense("x", by, cents), department: of }) === "yes"]).toEqual([who, of, by, cents, allows("request.decide", { targetDepartment: of, requesterMembershipId: `m-${by}`, amountCents: cents })]);
          }
          expect([who, of, by, standing.decidesJit(grant(by, { targetDepartment: of }))]).toEqual([who, of, by, allows("jit.decide", { targetDepartment: of, requesterMembershipId: `m-${by}` })]);
        }
        expect([who, of, standing.revokesJit(grant("ann", { targetDepartment: of }))]).toEqual([who, of, allows("jit.revoke", { targetDepartment: of })]);
      }
      expect([who, standing.people]).toEqual([who, allows("hr.offboard", { targetDepartment: "hr" })]);
      expect([who, standing.people]).toEqual([who, allows("placement.set", { targetDepartment: "hr", subjectMembershipId: "m-ann" })]);
      expect([who, standing.people]).toEqual([who, allows("identity.update", { targetDepartment: "hr" })]);
      expect([who, standing.responder, standing.decisions, standing.leadership]).toEqual([who, allows("soc.respond"), allows("decisions.read"), allows("exception.manage")]);
      for (const by of ["me", "ann"]) expect([who, by, standing.responder && !standing.caused(incident("i", by))]).toEqual([who, by, allows("soc.triage", { causedByUserId: by })]);
    }
  });

  it.each([["engineering", "member", "member", false], ["hr", "admin", "member", false], ["hr", "dept_admin", "member", true], ["engineering", "member", "auditor", true], ["executive", "leadership", "owner", true]] as const)(
    "puts the command center into the navigation of %s %s (%s): %s", async (department, tier, role, shown) => {
      placed(department, tier, { role });
      await open("/profile");
      await screen.findByTestId("mode");
      if (shown) expect(await screen.findByRole("link", { name: "SOC Command Center" })).toBeTruthy();
      else { await act(() => new Promise((resolve) => setTimeout(resolve, 60))); expect(screen.queryByRole("link", { name: "SOC Command Center" })).toBeNull(); }
    });

  it("asks for nothing in the command center that a department admin may not see", async () => {
    const { asked } = placed("finance", "dept_admin");
    await open("/soc");
    expect(await screen.findByRole("heading", { name: /^Live decisions/ })).toBeTruthy();
    expect([asked("/soc/"), asked("policy-exceptions")]).toEqual([[], []]);
  });
});

describe("department silos", () => {
  it("are locked without asking the server, and knocking is a choice", async () => {
    const { server, asked } = placed("engineering", "member");
    server.on("GET /api/v2/departments/finance/records", () => refusal(403, "forbidden", "You are not allowed to do this."));
    const { user } = await open("/departments");
    expect(await screen.findByText("engineering ledger")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /^Finance, locked/ }));
    expect(screen.getByRole("heading", { name: "Finance is closed to Engineering" })).toBeTruthy();
    expect(asked("/departments/finance")).toEqual([]);
    expect(screen.getByRole("link", { name: "Request temporary access" }).getAttribute("href")).toBe("/jit?department=finance");
    await user.click(screen.getByRole("button", { name: "Knock anyway" }));
    expect(await screen.findByText("DENY: department.cross_department")).toBeTruthy();
    expect(asked("/departments/finance")).toHaveLength(1);
    expect(screen.queryByRole("heading", { name: "People and their places" })).toBeNull();
  });

  it("open for a live grant, to read and nothing else, and not for one that ran out", async () => {
    placed("engineering", "member", { jit: [grant("me", { status: "approved", expiresAt: inMinutes(30) }), grant("me", { id: "old", targetDepartment: "hr", status: "approved", expiresAt: inMinutes(-1) })] });
    const { user } = await open("/departments");
    await user.click(await screen.findByRole("button", { name: /^Finance, open/ }));
    expect(await screen.findByText("finance ledger")).toBeTruthy();
    expect(screen.getByText("Read only, by temporary access")).toBeTruthy();
    expect(screen.getByRole("timer").textContent).toMatch(/^0:(30:00|29:\d\d)$/);
    expect(screen.queryByRole("button", { name: /Add record|^Edit/ })).toBeNull();
    expect(screen.getByRole("button", { name: /^HR, locked/ })).toBeTruthy();
  });

  it("offboard a person after the password, and say what ended", async () => {
    const { server } = placed("hr", "dept_admin", { people: [colleague("max", "it", "member"), colleague("ann", "executive", "leadership")] });
    server.on("POST /api/v2/ems/hr/offboard/m-max", (call) => call.headers.get("X-Step-Up-Token") ? { body: { membershipId: "m-max", offboardedAt: NOW(), tokenVersion: 2, sessionsRevoked: 2, refreshTokensRevoked: 2, deskSessionsClosed: 1, jitGrantsRevoked: 1 } } : refusal(403, "step_up_required"));
    const { user } = await open("/departments");
    const people = within(await screen.findByRole("list", { name: "People" }));
    expect(people.getAllByRole("button", { name: /^Offboard/ })).toHaveLength(1); // Not oneself, and not Leadership.
    await user.click(people.getByRole("button", { name: "Offboard Max Person" }));
    await user.click(within(screen.getByRole("alertdialog", { name: "Offboard Max Person?" })).getByRole("button", { name: "Offboard now" }));
    expect(server.sent("POST", "/offboard/m-max")).toHaveLength(0);
    await user.type(await screen.findByLabelText("Password"), PASSWORD);
    await user.click(screen.getByRole("button", { name: "Confirm" }));
    expect(await screen.findByText("Max Person is offboarded")).toBeTruthy();
    expect(screen.getByText(/2 sessions ended, 1 grant revoked/)).toBeTruthy();
    expect(server.sent("POST", "/offboard/m-max")).toHaveLength(1);
  });
});

describe("requests", () => {
  it("can never be decided by the person who asked, and stop an Admin at the limit", async () => {
    const { server, changes } = placed("engineering", "admin", { approvals: [expense("own", "me", 100), expense("small", "ann", 50_000), expense("large", "ann", 50_001)] });
    server.on("POST /api/v2/ems/approvals/small/decide", () => ({ body: {} }));
    const { user } = await open("/workspace");
    await user.click(await screen.findByRole("button", { name: "Approvals (1)" }));
    const rows = within(screen.getByRole("list", { name: "Requests" })).getAllByRole("listitem").map((row) => within(row));
    expect(rows[0]!.getByText("Your own request: someone else decides")).toBeTruthy();
    expect(rows[0]!.queryByRole("button")).toBeNull();
    expect(rows[1]!.getByText("Within the $500 Admin limit")).toBeTruthy();
    expect(rows[2]!.getByText("Above the $500 Admin limit")).toBeTruthy();
    expect(rows[2]!.queryByRole("button")).toBeNull();
    await user.click(rows[1]!.getByRole("button", { name: /^Approve/ }));
    await waitFor(() => expect(changes()).toEqual(["POST /api/v2/ems/approvals/small/decide"]));
    expect(server.sent("POST", "/decide")[0]!.body).toEqual({ decision: "approve" });
  });

  it("for temporary access go out as the contract has them", async () => {
    const { server } = placed("engineering", "member");
    server.on("POST /api/v2/jit/requests", () => ({ status: 201, body: {} }));
    const { user } = await open("/jit?department=finance");
    const dialog = within(await screen.findByRole("dialog", { name: "Request access" }));
    await user.click(dialog.getByRole("button", { name: "48 h" }));
    await user.type(dialog.getByLabelText("Why do you need it?"), "Match the invoices");
    await user.click(dialog.getByRole("button", { name: "Request access" }));
    await waitFor(() => expect(server.sent("POST", "/jit/requests").map(({ body }) => body)).toEqual([{ targetDepartment: "finance", durationMinutes: 2880, reason: "Match the invoices" }]));
  });

  it("for temporary access are decided by the target's admin, and revoked with one click", async () => {
    const { server, changes } = placed("finance", "dept_admin", { jit: [grant("ann"), grant("max", { status: "approved", expiresAt: inMinutes(5) })] });
    server.on("POST /api/v2/jit/requests/j-ann/decide", () => ({ body: {} }));
    server.on("POST /api/v2/jit/requests/j-max/revoke", () => ({ body: {} }));
    const { user } = await open("/jit");
    await user.click(await screen.findByRole("button", { name: "Approve 1 hour for Ann Person" }));
    await user.click(screen.getByRole("button", { name: "Open now (1)" }));
    await user.click(screen.getByRole("button", { name: "Revoke access of Max Person" }));
    await waitFor(() => expect(changes()).toEqual(["POST /api/v2/jit/requests/j-ann/decide", "POST /api/v2/jit/requests/j-max/revoke"]));
  });
});

describe("incidents", () => {
  it("that a person caused show a badge in place of every triage button", async () => {
    const { changes } = placed("it", "dept_admin", { incidents: [incident("mine", "me")] });
    const { user } = await open("/soc");
    const row = within(await screen.findByRole("list", { name: "Incidents" }));
    expect(row.getByText("Blocked: own incident")).toBeTruthy();
    expect(row.queryByRole("button", { name: /Investigate/ })).toBeNull();
    await user.click(row.getByRole("button", { name: "Reached for HR records without access" }));
    const drawer = within(screen.getByRole("dialog", { name: "Incident" }));
    expect(drawer.getByText("Blocked: own incident")).toBeTruthy();
    expect(drawer.queryByRole("button", { name: /Investigate|contained|Resolve/ })).toBeNull();
    await user.keyboard("{Enter}");
    expect(changes()).toEqual([]);
  });

  it("of others move on one step at a time, and need a note at the end", async () => {
    const { server } = placed("it", "dept_admin", { incidents: [incident("one", "ann"), incident("two", "ann", { status: "contained", evidenceIntact: false })] });
    for (const id of ["one", "two"]) server.on(`PATCH /api/v2/soc/incidents/${id}`, () => ({ body: {} }));
    const { user } = await open("/soc");
    await user.click(await screen.findByRole("button", { name: /^Investigate/ }));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Investigate" }));
    await waitFor(() => expect(server.sent("PATCH", "/incidents/one").map(({ body }) => body)).toEqual([{ status: "investigating" }]));
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: /^Contained/ }));
    expect(screen.getByText("Evidence was changed")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /^Resolve:/ }));
    const drawer = within(screen.getByRole("dialog"));
    await user.click(drawer.getByRole("button", { name: "Resolve" }));
    expect(server.sent("PATCH", "/incidents/two")).toHaveLength(0);
    await user.type(drawer.getByLabelText("How was it resolved?"), "Talked to them, no harm done");
    await user.click(drawer.getByRole("button", { name: "Resolve" }));
    await waitFor(() => expect(server.sent("PATCH", "/incidents/two").map(({ body }) => body)).toEqual([{ status: "resolved", resolutionNote: "Talked to them, no harm done" }]));
  });
});

describe("the client", () => {
  it("never sends a v2 change to a company that another tab switched to", async () => {
    const { server, changes } = placed("engineering", "member");
    const { api } = await open("/profile");
    server.expireAccessTokens();
    server.on("POST /v1/auth/refresh", () => ({ body: { accessToken: "access-other", expiresIn: 900, organizationId: OTHER.id } }));
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 3600_000);
    await expect(api.call("/api/v2/ems/desk/clock-in", { method: "POST" })).rejects.toMatchObject({ code: "company_changed" });
    expect(changes()).toEqual([]);
    vi.restoreAllMocks();
  });
});

describe("on a public demo", () => {
  it("changes are labelled as view only, and nothing is sent", async () => {
    const { server, changes } = placed("engineering", "admin", { approvals: [expense("small", "ann", 100)] });
    server.on("POST /v1/auth/refresh", () => ({ body: { accessToken: "access-0", expiresIn: 900, organizationId: "11111111-1111-4111-8111-111111111111", demo: true } }));
    server.on("GET /me/permissions", () => ({ body: { permissions: GRANTS.member } }));
    const { user } = await open("/workspace");
    expect(await screen.findByText("View only.")).toBeTruthy();
    const clock = await screen.findByRole<HTMLButtonElement>("button", { name: "Clock in" });
    expect([clock.disabled, clock.title]).toEqual([true, "View only: many people share this demo account"]);
    await user.click(clock);
    expect(changes()).toEqual([]);
  });

  it("offers the personas of the contract, each with the place it says", () => {
    vi.stubEnv("VITE_DEMO_EMAIL", "demo@heimdall.example");
    vi.stubEnv("VITE_DEMO_PASSWORD", PASSWORD);
    vi.stubEnv("VITE_DEMO_ACCOUNTS", /VITE_DEMO_ACCOUNTS=(.+)/.exec(readFileSync(".env.development", "utf8"))![1]!);
    const listed = [...readFileSync("../docs/V2_API_CONTRACT.md", "utf8").matchAll(/^\| `(\w+@heimdall\.example)` \| [^|]+ \| (\w+), (\w+) \|/gm)].map(([, email, department, tier]) => ({ email: email!, department: department!, tier: tier! }));
    expect(listed).toHaveLength(8);
    expect(demoPeople().map(({ email }) => email).sort()).toEqual(listed.map(({ email }) => email).sort());
    for (const { email, department, tier } of listed.filter(({ tier }) => tier === "dept_admin")) {
      expect(demoPeople().find((person) => person.email === email)!.title.toLowerCase()).toBe(`${department} ${tier === "dept_admin" ? "department admin" : tier}`);
    }
    vi.unstubAllEnvs();
  });
});

describe("the breach sandbox", () => {
  const BREACH = "POST /api/v2/public/breach-demo";
  const diff = { sequence: 41, action: "members.roles_changed", tamperedField: "changes.roles.to", originalValue: "Admin", tamperedValue: "Member", expectedHash: "c".repeat(64), actualHash: "5".repeat(64), nextEventPreviousHash: "c".repeat(64) };
  const verdict = (scenario: string, more = {}) => ({ body: { scenario, decision: "DENY", ruleId: "department.cross_department", severity: "high", latencyUs: 12, reason: "hr reached for finance", httpStatus: 403, ...more } });

  it("asks nothing until someone attacks, needs no account, and shows the server's own verdict", async () => {
    const server = fakeApi({ signedIn: false });
    server.on(BREACH, (call) => verdict(call.body!.scenario as string));
    const { user } = await open("/");
    expect(server.calls.filter(({ path }) => path.startsWith("/api"))).toEqual([]);
    const attacks = within(screen.getByRole("group", { name: "Attacks" })).getAllByRole("button");
    expect(attacks.map((card) => card.textContent)).toEqual(["Replay Offboarded JWT", "Read Finance Ledger as HR", "Self-Approve 48h JIT Access", "Tamper Audit Row #41"].map((title) => expect.stringContaining(title) as unknown as string));
    for (const card of attacks) await user.click(card);
    expect(server.calls.filter(({ path }) => path.startsWith("/api")).map(({ body, headers }) => [body!.scenario, headers.get("Authorization")])).toEqual(["offboard_jwt_replay", "hr_read_finance", "jit_self_approve", "audit_row_tamper"].map((scenario) => [scenario, null]));
    const shown = screen.getByTestId("verdict").textContent!;
    for (const part of ["DENY", "403", "department.cross_department", "high", "12\u00a0µs"]) expect(shown).toContain(part);
  });

  it("turns the room crimson for a tampered row, and calms it again", async () => {
    const server = fakeApi({ signedIn: false });
    server.on(BREACH, () => verdict("audit_row_tamper", { ruleId: "audit.chain_broken", severity: "critical", httpStatus: 409, chainDiff: diff }));
    const { user, unmount } = await open("/");
    await user.click(screen.getByRole("button", { name: /^Tamper Audit Row #41/ }));
    expect(document.documentElement.dataset.mood).toBe("alert");
    const box = within(screen.getByTestId("verdict"));
    for (const text of [diff.expectedHash, diff.actualHash]) expect(box.getByText(text)).toBeTruthy();
    await user.click(box.getByRole("button", { name: "Verify & Restore" }));
    expect(document.documentElement.dataset.mood).toBeUndefined();
    expect(box.getByText("The row is back, and the chain adds up")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /^Tamper Audit Row #41/ }));
    unmount();
    expect(document.documentElement.dataset.mood).toBeUndefined();
  });

  it("says so when the limit is reached", async () => {
    const server = fakeApi({ signedIn: false });
    server.on(BREACH, () => refusal(429, "too_many_attempts", "Too many attempts. Try again later.", { "Retry-After": "30" }));
    const { user } = await open("/");
    await user.click(screen.getByRole("button", { name: /^Read Finance/ }));
    expect(await screen.findByText("Too many attempts. Try again later.")).toBeTruthy();
  });
});

describe("the sounds", () => {
  let made = 0;
  beforeEach(() => {
    made = 0;
    const part = { gain: { setValueAtTime() {}, exponentialRampToValueAtTime() {} }, frequency: { exponentialRampToValueAtTime() {} }, connect: (to: unknown) => to, start() {}, stop() {} };
    vi.stubGlobal("AudioContext", class { state = "running"; currentTime = 0; destination = {}; });
    vi.stubGlobal("OscillatorNode", class { constructor() { made++; Object.assign(this, part); } });
    vi.stubGlobal("GainNode", class { constructor() { Object.assign(this, part); } });
  });
  const touched = (hasBeenActive: boolean) => Object.defineProperty(navigator, "userActivation", { configurable: true, value: { hasBeenActive } });
  afterEach(() => { delete (navigator as { userActivation?: unknown }).userActivation; });
  const rest = () => act(() => new Promise((resolve) => setTimeout(resolve, 100)));

  it("last less than 120 ms each, and need no file", () => {
    for (const parts of Object.values(CUES)) for (const part of parts) expect((part.at ?? 0) + part.for).toBeLessThan(0.12);
    expect(readdirSync(".", { recursive: true, encoding: "utf8" }).filter((path) => !path.startsWith("node_modules") && /\.(mp3|wav|ogg|m4a|aac|flac)$/.test(path))).toEqual([]);
  });

  it("wait for a touch, and stay silent when muted or when motion is unwelcome", async () => {
    touched(false);
    cue("deny");
    expect(made).toBe(0);
    touched(true);
    cue("deny");
    expect(made).toBe(CUES.deny.length);
    await rest();
    localStorage.setItem("heimdall.sound", "off");
    cue("deny");
    localStorage.clear();
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduce") }));
    cue("deny");
    expect(made).toBe(CUES.deny.length);
  });

  it("are switched off in the glass bar and in the console, and stay off", async () => {
    fakeApi({ signedIn: false });
    const { user, unmount } = await open("/");
    await user.click(within(screen.getByRole("navigation", { name: "Main" })).getByRole("button", { name: "Mute sounds" }));
    expect(localStorage.getItem("heimdall.sound")).toBe("off");
    unmount();
    fakeApi();
    await open("/profile");
    expect(await screen.findByRole("button", { name: "Turn sounds on" })).toBeTruthy();
  });
});

it("calls an Admin an Admin", () => {
  const files = readdirSync("src", { withFileTypes: true, recursive: true }).filter((file) => /\.(tsx?|css)$/.test(file.name)).map((file) => join(file.parentPath, file.name));
  expect(files.filter((path) => /line manager|team lead\b/i.test(readFileSync(path, "utf8")))).toEqual([]);
});
