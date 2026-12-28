/** Each person's own navigation: what is in it, what it is called, and where it begins. */
import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Department, SystemRole, WorkspaceTier } from "../src/api/types";
import { fakeApi, PASSWORD, refusal } from "./fake-api";
import { open } from "./render";
import { setWidth } from "./setup";

const DAILY = ["My Workspace", "Department Silos", "Just-in-Time Access"];
const SELF = ["Profile & Identity", "Security & Sessions"];
const EVERYTHING = ["Overview", "My Workspace", "Tenants & Realms", "Department Silos", "Just-in-Time Access", "Access Control / RBAC", "Team & Members", "Audit Logs & 3D Chain", "SOC Command Center", ...SELF];

/** Written out by hand on purpose: v1 role, department, tier, badge, first page, and every link in order. */
const RAILS: [SystemRole, Department, WorkspaceTier, string, string, string[]][] = [
  ["member", "engineering", "member", "Member Desk", "My Workspace.", [...DAILY, ...SELF]],
  ["member", "finance", "member", "Member Desk", "My Workspace.", [...DAILY, ...SELF]],
  ["admin", "engineering", "admin", "Team Admin", "Chain Verified.", ["Overview", ...DAILY, "Team & Members", ...SELF]],
  ["member", "it", "admin", "Team Admin", "Welcome Back.", ["Overview", ...DAILY, "Team & Members", ...SELF]],
  ["admin", "engineering", "member", "Team Admin", "Chain Verified.", ["Overview", ...DAILY, "Team & Members", ...SELF]],
  ["member", "hr", "dept_admin", "HR Silo", "My Workspace.", [...DAILY, "Team & Members", "SOC Command Center", ...SELF]],
  ["member", "finance", "dept_admin", "Finance Silo", "My Workspace.", [...DAILY, "SOC Command Center", ...SELF]],
  ["member", "it", "dept_admin", "IT Security", "My Workspace.", [...DAILY, "SOC Command Center", ...SELF]],
  ["auditor", "engineering", "member", "Compliance Auditor", "Chain Verified.", ["Overview", "Audit Logs & 3D Chain", "SOC Command Center", ...SELF]],
  ["owner", "executive", "leadership", "Executive Command", "Chain Verified.", EVERYTHING],
  // The server refuses the audit log to someone without that permission, so not even Leadership is offered it.
  ["member", "executive", "leadership", "Executive Command", "Welcome Back.", EVERYTHING.filter((page) => page !== "Audit Logs & 3D Chain")],
];

function placed(role: SystemRole, department: Department, workspaceTier: WorkspaceTier, signedIn = true) {
  const server = fakeApi({ role, signedIn });
  server.on("GET /api/v2/ems/members", () => ({ body: { next: null, members: [{ membershipId: "m-me", userId: "me", name: "Me Myself", email: "me@example.com", department, workspaceTier, status: "active", offboardedAt: null, isMe: true }] } }));
  return server;
}
const rail = () => within(screen.getByRole("navigation", { name: "Main" })).getAllByRole("link").map((link) => link.textContent);
afterEach(() => vi.unstubAllEnvs());

describe.each(RAILS)("%s, %s %s", (role, department, tier, badge, heading, links) => {
  it(`has the rail "${badge}" and starts at "${heading}"`, async () => {
    placed(role, department, tier, false);
    const { user } = await open("/login");
    await user.type(screen.getByLabelText("Email"), "me@example.com");
    await user.type(screen.getByLabelText("Password"), PASSWORD);
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect(await screen.findByRole("heading", { level: 1, name: heading })).toBeTruthy();
    expect(rail()).toEqual(links);
    expect(screen.getByTestId("mode").textContent).toContain(badge);
  });
});

it("keeps a page outside the rail open for someone who goes there and may see it", async () => {
  placed("member", "engineering", "member");
  await open("/team");
  expect(await screen.findByRole("heading", { level: 1, name: "Team & Members." })).toBeTruthy();
  expect(await screen.findByText("Max Member")).toBeTruthy();
  expect(rail()).not.toContain("Team & Members");
});

it("offers nothing but the own account before it knows who somebody is, and then does not guess", async () => {
  const server = placed("member", "engineering", "member");
  let answer = () => {};
  const wait = new Promise<void>((resolve) => { answer = resolve; });
  const fetched = globalThis.fetch;
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => { if (url.includes("/ems/members")) await wait; return fetched(url, init); });
  await open("/profile");
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
  expect(rail()).toEqual(SELF);
  await act(async () => { answer(); await wait; });
  await waitFor(() => expect(rail()).toEqual([...DAILY, ...SELF]));
  expect(server.calls.some(({ path }) => path.includes("audit"))).toBe(false);
});

it("falls back to the role of the console when the workspace does not answer", async () => {
  const server = fakeApi({ role: "auditor" });
  server.on("GET /api/v2/ems/members", () => refusal(503, "unavailable"));
  await open("/profile");
  await waitFor(() => expect(screen.getByTestId("mode").textContent).toContain("Compliance Auditor"), { timeout: 9000 });
  expect(rail()).toContain("Audit Logs & 3D Chain");
}, 12_000);

it("has the badge on the narrow rail and in the drawer of a phone as well", async () => {
  setWidth(1024);
  placed("member", "it", "dept_admin");
  const { unmount } = await open("/profile");
  expect((await screen.findByRole("img", { name: "Workspace: IT Security" }))).toBeTruthy();
  unmount();
  setWidth(375);
  const { user } = await open("/profile");
  await user.click(screen.getByRole("button", { name: "Open navigation" }));
  const drawer = within(screen.getByRole("dialog", { name: "Navigation" }));
  expect((await drawer.findByTestId("mode")).textContent).toContain("IT Security");
  expect(drawer.getAllByRole("link").map((link) => link.textContent).slice(1)).toEqual([...DAILY, "SOC Command Center", ...SELF]);
});
