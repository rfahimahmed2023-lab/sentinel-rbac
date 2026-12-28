/** Who the pages let change a name or a photo, and what they send. The rule itself is tested in test/identity.test.ts of the API. */
import { screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Department, SystemRole, WorkspaceTier } from "../src/api/types";
import { alertText, eventActionTitle } from "../src/lib/alerts";
import { actionLabel } from "../src/lib/format";
import { DEMO, event, fakeApi, PASSWORD, refusal } from "./fake-api";
import { open } from "./render";

const PNG = "data:image/png;base64,iVBORw0KGgo=";
const NOTE = "Governed by HR & Leadership";

function placed(department: Department, workspaceTier: WorkspaceTier, role: SystemRole = "member") {
  const server = fakeApi({ role });
  server.on("GET /api/v2/ems/members", () => ({ body: { next: null, members: server.members.map((member) => ({
    membershipId: member.id, userId: member.userId, name: member.name, email: member.email, status: member.status, offboardedAt: member.userId === "sue" ? "2026-12-20T10:00:00Z" : null, isMe: member.userId === "me",
    ...(member.userId === "me" ? { department, workspaceTier } : member.userId === "ann" ? { department: "executive", workspaceTier: "leadership" } : { department: "it", workspaceTier: "member" }),
  })) } }));
  for (const path of ["/jit/requests", ...["hr", "finance", "it", department].map((of) => `/departments/${of}/records`)]) server.on(`GET /api/v2${path}`, () => ({ body: { requests: [], records: [] } }));
  return { server, sent: () => server.calls.filter(({ method, path }) => method !== "GET" && !path.startsWith("/v1/auth/refresh")).map(({ method, path, body }) => [method, path, body]) };
}
const card = async () => within(await screen.findByRole("region", { name: "Profile & Identity" }));
afterEach(() => vi.unstubAllEnvs());

describe("the own profile", () => {
  it.each([["engineering", "member"], ["engineering", "admin"], ["finance", "dept_admin"], ["it", "dept_admin"], ["hr", "member"], ["hr", "admin"]] as const)(
    "of %s %s is read-only, says who governs it, and sends nothing", async (department, tier) => {
      const { sent } = placed(department, tier);
      await open("/profile");
      const mine = await card();
      expect(await mine.findByText(NOTE)).toBeTruthy();
      expect(await mine.findByText("Me Myself")).toBeTruthy();
      expect(mine.queryByRole("button")).toBeNull();
      expect(screen.queryByLabelText("Profile photo")).toBeNull();
      expect(sent()).toEqual([]);
    });

  it("is read-only as well while it is not known who somebody is", async () => {
    const { server } = placed("hr", "dept_admin");
    server.on("GET /api/v2/ems/members", () => refusal(503, "unavailable"));
    await open("/profile");
    const mine = await card();
    await mine.findByText("Me Myself");
    expect(mine.queryByRole("button")).toBeNull();
    expect(await mine.findByText(NOTE, undefined, { timeout: 9000 })).toBeTruthy();
  }, 12_000);

  it.each([["hr", "dept_admin", "member"], ["executive", "leadership", "owner"]] as const)("of %s %s can be changed, and the new name shows everywhere", async (department, tier, role) => {
    const { sent } = placed(department, tier, role);
    const { user } = await open("/profile");
    const mine = await card();
    expect(await mine.findByRole("button", { name: "Upload Photo" })).toBeTruthy();
    expect(mine.queryByText(NOTE)).toBeNull();
    await user.click(mine.getByRole("button", { name: "Edit name" }));
    const drawer = within(screen.getByRole("dialog", { name: "Edit Me Myself" }));
    expect((drawer.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
    const name = drawer.getByLabelText("Full name");
    await user.clear(name);
    await user.type(name, "Sofia Marchetti");
    await user.click(drawer.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent()).toEqual([["PATCH", "/api/v2/ems/members/m-me/identity", { name: "Sofia Marchetti" }]]);
    await waitFor(() => expect(screen.getAllByText("Sofia Marchetti")).toHaveLength(2)); // Card and sidebar.
  });
});

describe("the list of people", () => {
  it("lets HR change a name and photo, but not of Leadership or someone who left, and sends only what changed", async () => {
    const { server, sent } = placed("hr", "dept_admin");
    server.members.find(({ userId }) => userId === "max")!.avatarUrl = PNG;
    const { user } = await open("/departments");
    const people = within(await screen.findByRole("list", { name: "People" }));
    expect(people.getAllByRole("button", { name: /^Identity/ }).map((button) => button.textContent)).toEqual(["Identity Me Myself", "Identity Max Member"]);
    expect(people.getByText("Only Leadership can change this")).toBeTruthy();
    await waitFor(() => expect(document.querySelectorAll(`img[src="${PNG}"]`)).toHaveLength(1));

    await user.click(people.getByRole("button", { name: "Identity Max Member" }));
    const drawer = within(screen.getByRole("dialog", { name: "Edit Max Member" }));
    await user.click(drawer.getByRole("button", { name: "Remove photo" }));
    expect(drawer.queryByRole("button", { name: "Remove photo" })).toBeNull();
    expect(sent()).toEqual([]); // Not before it is saved.
    await user.click(drawer.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(sent()).toEqual([["PATCH", "/api/v2/ems/members/m-max/identity", { avatarUrl: null }]]);
    await waitFor(() => expect(document.querySelectorAll(`img[src="${PNG}"]`)).toHaveLength(0));
  });

  it("lets Leadership change everyone, Leadership included", async () => {
    placed("executive", "leadership", "owner");
    await open("/departments");
    const people = within(await screen.findByRole("list", { name: "People" }));
    expect(people.getAllByRole("button", { name: /^Identity/ }).map((button) => button.textContent)).toEqual(["Identity Me Myself", "Identity Ann Admin", "Identity Max Member"]);
  });

  it("keeps the drawer open and says why when the server refuses", async () => {
    const { server } = placed("hr", "dept_admin");
    server.on("PATCH /api/v2/ems/members/m-max/identity", () => refusal(403, "forbidden", "You are not allowed to do this."));
    const { user } = await open("/departments");
    await user.click(await screen.findByRole("button", { name: "Identity Max Member" }));
    const drawer = within(screen.getByRole("dialog", { name: "Edit Max Member" }));
    await user.type(drawer.getByLabelText("Full name"), "!");
    await user.click(drawer.getByRole("button", { name: "Save" }));
    expect(await drawer.findByText("You are not allowed to do this.")).toBeTruthy();
  });
});

it("a demo account sees the controls of HR and Leadership switched off", async () => {
  const owner = DEMO.find(({ role }) => role === "owner")!;
  const server = fakeApi({ signedIn: false, guardDemo: true });
  server.on("GET /api/v2/ems/members", () => ({ body: { next: null, members: [{ membershipId: "m-1", userId: owner.id, name: owner.name, email: owner.email, department: "executive", workspaceTier: "leadership", status: "active", offboardedAt: null, isMe: true }] } }));
  for (const path of ["/jit/requests", ...["hr", "finance", "it", "executive"].map((of) => `/departments/${of}/records`)]) server.on(`GET /api/v2${path}`, () => ({ body: { requests: [], records: [] } }));
  const { user, api } = await open("/login");
  await api.signIn({ email: owner.email, password: PASSWORD });
  await user.click(await screen.findByRole("link", { name: "Department Silos" }));
  expect((await screen.findByRole<HTMLButtonElement>("button", { name: /^Identity/ })).disabled).toBe(true);
  await user.click(screen.getByRole("link", { name: "Profile & Identity" }));
  const mine = await card();
  expect(await mine.findByText(/nobody can change its name or photo/)).toBeTruthy();
  expect(mine.queryByRole("button")).toBeNull();
});

it("the audit log has words for every change of an identity", () => {
  expect(["identity.name_updated", "identity.avatar_updated", "identity.avatar_removed"].map(actionLabel)).toEqual(["Corporate name changed", "Corporate photo changed", "Corporate photo removed"]);
});

it("an event says who changed whom, and never that the one who did it was changed", async () => {
  const change = (action: string) => event(4, { action, actorId: "ann", targetType: "user", targetId: "max", changes: { membership_id: "m-max", from: "Max", to: "Max Member" } });
  expect(alertText(change("identity.name_updated"), "Ann")).toBe("Ann changed a person’s corporate name.");
  expect(alertText(change("identity.avatar_updated"), "Ann")).toBe("Ann changed a person’s corporate photo.");
  expect(alertText(change("identity.avatar_removed"), "Ann")).toBe("Ann removed a person’s corporate photo.");
  const denied = event(5, { action: "access.denied", outcome: "denied", changes: { reason: "identity.not_authorized" } });
  expect(eventActionTitle(denied)).toBe("Tried to change a corporate name or photo");
  expect(eventActionTitle({ ...denied, changes: { reason: "identity.leadership_only" } })).toBe("Tried to change the name or photo of someone in Leadership");
  const { server } = placed("executive", "leadership", "owner");
  server.events.unshift(change("identity.name_updated"));
  const { user } = await open("/audit");
  await user.click(await screen.findByRole("button", { name: "Corporate name changed" }));
  const drawer = within(await screen.findByRole("dialog", { name: "Event 4" }));
  expect(drawer.getByText("Ann Admin")).toBeTruthy();
  expect(drawer.getByText("Max Member")).toBeTruthy();
});
