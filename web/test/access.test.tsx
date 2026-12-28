import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { SystemRole } from "../src/api/types";
import { outranks, powerOf } from "../src/lib/permissions";
import { fakeApi, GRANTS, PASSWORD, refusal } from "./fake-api";
import { open } from "./render";

const links = () => within(screen.getByRole("navigation", { name: "Main" })).getAllByRole("link").map((link) => link.textContent);

describe("what each role sees", () => {
  it.each<[SystemRole, { audit: boolean; invite: boolean; export: boolean }]>([
    ["owner", { audit: true, invite: true, export: true }],
    ["admin", { audit: true, invite: true, export: true }],
    ["auditor", { audit: true, invite: false, export: true }],
    ["member", { audit: false, invite: false, export: false }],
  ])("%s", async (role, may) => {
    const server = fakeApi({ role });
    const { unmount } = await open("/team");
    await screen.findByText("Max Member");
    // An Admin may read the log, as the page below shows. It is just not among the pages of their day.
    expect(links().includes("Audit Logs & 3D Chain")).toBe(may.audit && role !== "admin");
    expect(Boolean(screen.queryByRole("button", { name: "Invite person" }))).toBe(may.invite);
    unmount();

    await open("/audit");
    if (may.audit) expect(await screen.findByRole("button", { name: "Export CSV" })).toBeTruthy();
    else expect(await screen.findByText(/does not include the audit log/)).toBeTruthy();

    // Asking for something the role lacks would leave a denial in the audit log, so the page must not ask.
    const asked = new Set(server.calls.filter((call) => call.path.startsWith("/v1/orgs/")).map((call) => call.path.split("?")[0]!.split("/")[4]));
    const needs = { roles: "roles.read", invitations: "members.invite", "audit-events": "audit.read", members: "members.read" } as const;
    for (const [path, permission] of Object.entries(needs)) if (!GRANTS[role].includes(permission)) expect(asked).not.toContain(path);
  });

  it("offers an Admin actions only on people below them, and no action on themselves", async () => {
    fakeApi({ role: "admin" });
    const { user } = await open("/team");
    await screen.findByText("Max Member");
    await waitFor(() => expect(screen.getAllByRole("button", { name: /^Actions for/ })).toHaveLength(2));
    expect(screen.queryByRole("button", { name: "Actions for Ann Admin" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Actions for Me Myself" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Actions for Max Member" }));
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Change role", "Suspend", "Remove"]);
    await user.click(screen.getByRole("menuitem", { name: "Change role" }));
    const options = within(screen.getByRole("alertdialog")).getAllByRole<HTMLOptionElement>("option").filter((option) => !option.disabled);
    expect(options.map((option) => option.textContent)).toEqual(["Auditor", "Member"]);
  });

  it("copies the backend's rank rule", () => {
    const roles = (Object.keys(GRANTS) as SystemRole[]).map((name) => ({ id: name, name, description: null, systemRole: name, permissions: GRANTS[name] }));
    const beats = (a: string, b: string) => outranks(powerOf([a], roles), powerOf([b], roles));
    const order = ["owner", "admin", "auditor", "member"];
    for (const [i, a] of order.entries()) for (const [j, b] of order.entries()) expect([a, b, beats(a, b)]).toEqual([a, b, a === "owner" || i < j]);
  });

  it("shows the matrix and the same policy as JSON", async () => {
    fakeApi();
    const { user } = await open("/rbac");
    const row = (await screen.findByText("members.remove")).closest("tr")!;
    expect(within(row).getAllByText(/^(Allowed|Refused)$/).map((cell) => cell.textContent)).toEqual(["Allowed", "Allowed", "Refused", "Refused"]);
    await user.click(screen.getByRole("button", { name: "JSON policy" }));
    await user.click(screen.getByRole("button", { name: "Auditor" }));
    const policy = JSON.parse(screen.getByLabelText("policy for Auditor", { selector: "pre" }).textContent!);
    expect(policy).toMatchObject({ role: "auditor", default: "deny", tenant: { name: "Northwind" } });
    expect(policy.allow.map((entry: { permission: string }) => entry.permission).sort()).toEqual([...GRANTS.auditor].sort());
  });
});

describe("the password prompt", () => {
  async function suspendMax() {
    const { user, ...rest } = await open("/team");
    await screen.findByText("Max Member");
    await user.click(await screen.findByRole("button", { name: "Actions for Max Member" }));
    await user.click(screen.getByRole("menuitem", { name: "Suspend" }));
    await user.click(within(screen.getByRole("alertdialog", { name: "Suspend member" })).getByRole("button", { name: "Suspend" }));
    return { user, ...rest, prompt: await screen.findByRole("alertdialog", { name: "Confirm your password" }) };
  }

  it("comes before the action, which then runs once with the proof", async () => {
    const server = fakeApi();
    const { user, prompt } = await suspendMax();
    expect(server.sent("PATCH", "/members/m-max")).toEqual([]);
    await user.type(within(prompt).getByLabelText("Password"), PASSWORD);
    await user.click(within(prompt).getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    const [sent, ...more] = server.sent("PATCH", "/members/m-max");
    expect(more).toEqual([]);
    expect(sent!.body).toEqual({ status: "suspended" });
    expect(sent!.headers.get("X-Step-Up-Token")).toBe("step-up-secret");
    expect(screen.getByText(/^[45]:\d\d$/)).toBeTruthy(); // The countdown in the top bar.
  });

  it("shows a wrong password at the field and lets the person try again", async () => {
    const server = fakeApi();
    const { user, prompt } = await suspendMax();
    await user.type(within(prompt).getByLabelText("Password"), "wrong{Enter}");
    expect(await within(prompt).findByText("The password is incorrect.")).toBeTruthy();
    expect(server.sent("PATCH", "/members/m-max")).toEqual([]);
    await user.type(within(prompt).getByLabelText("Password"), `${PASSWORD}{Enter}`);
    await waitFor(() => expect(server.sent("PATCH", "/members/m-max")).toHaveLength(1));
  });

  it("can be cancelled, and then nothing happens and nothing is reported as an error", async () => {
    const server = fakeApi();
    const { user, prompt } = await suspendMax();
    await user.click(within(prompt).getByRole("button", { name: "Cancel" }));
    const question = await screen.findByRole("alertdialog", { name: "Suspend member" });
    expect(within(question).queryByRole("alert")).toBeNull();
    expect(server.sent("PATCH", "/members/m-max")).toEqual([]);
  });

  it("also appears when the server asks for it, and the request is repeated", async () => {
    const server = fakeApi();
    const { user, api } = await open("/team");
    await screen.findByText("Max Member");
    await api.confirmPassword(PASSWORD);
    let refused = false;
    server.on("PATCH /members/m-max", () => (refused ? undefined : (refused = true, refusal(403, "step_up_required"))));
    const change = api.call(`/v1/orgs/${api.getState().organizationId}/members/m-max`, { method: "PATCH", body: { status: "suspended" }, stepUp: true });
    const prompt = await screen.findByRole("alertdialog", { name: "Confirm your password" });
    await user.type(within(prompt).getByLabelText("Password"), `${PASSWORD}{Enter}`);
    await expect(change).resolves.toBeUndefined();
    expect(server.sent("PATCH", "/members/m-max")).toHaveLength(2);
  });

  it("guards the audit export", async () => {
    const server = fakeApi({ role: "auditor" });
    URL.createObjectURL = () => "blob:x";
    HTMLAnchorElement.prototype.click = () => {};
    const { user } = await open("/audit");
    await user.click(await screen.findByRole("button", { name: "Export CSV" }));
    const prompt = await screen.findByRole("alertdialog", { name: "Confirm your password" });
    expect(server.sent("POST", "/audit-events/export")).toEqual([]);
    await user.type(within(prompt).getByLabelText("Password"), `${PASSWORD}{Enter}`);
    expect(await screen.findByText("Exported 3 events.")).toBeTruthy();
    expect(server.sent("POST", "/audit-events/export").map((call) => call.body)).toEqual([{ format: "csv" }]);
  });

  it("does not suspend, remove or revoke on a single click", async () => {
    const server = fakeApi();
    const { user } = await open("/security");
    await user.click(await screen.findByRole("button", { name: "Revoke" }));
    expect(server.sent("DELETE", "/sessions/s2")).toEqual([]);
    await user.click(within(screen.getByRole("alertdialog", { name: "Revoke device" })).getByRole("button", { name: "Revoke" }));
    await waitFor(() => expect(server.sent("DELETE", "/sessions/s2")).toHaveLength(1));
  });
});
