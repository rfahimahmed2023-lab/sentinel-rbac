import { act, screen, within } from "@testing-library/react";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { COMPANY, DEMO, event, fakeApi, PASSWORD } from "./fake-api";
import { open } from "./render";

/** The public demo: a real server marks these accounts in each token answer and refuses every change. */
beforeEach(() => {
  vi.stubEnv("VITE_DEMO_EMAIL", DEMO[2]!.email);
  vi.stubEnv("VITE_DEMO_PASSWORD", PASSWORD);
  vi.stubEnv("VITE_DEMO_ACCOUNTS", DEMO.map(({ role, email }) => `${role}:${email}`).join(","));
});
afterEach(() => vi.unstubAllEnvs());

async function visit(role: string) {
  const server = fakeApi({ signedIn: false, guardDemo: true });
  for (const { id, name, email, role } of DEMO) server.members.push({ ...server.members[1]!, id: `m-${id}`, userId: id, name, email, roles: [{ id: `role-${role}`, name: role[0]!.toUpperCase() + role.slice(1) }] });
  const view = await open("/login");
  await act(() => view.api.signIn({ email: DEMO.find((one) => one.role === role)!.email, password: PASSWORD }));
  await screen.findAllByRole("button", { name: /^Viewing as/ });
  return { server, ...view };
}
const SAID = /Many people share this demo account/;
const changes = (server: Awaited<ReturnType<typeof visit>>["server"]) =>
  server.calls.filter(({ method, path }) => method !== "GET" && !/login|logout|refresh|verify$/.test(path)).map(({ method, path }) => `${method} ${path}`);

describe("in the public demo", () => {
  it("nothing that would change something is sent, and no password is asked for", async () => {
    const { server, api } = await visit("owner");
    const company = `/v1/orgs/${COMPANY.id}`;
    for (const [method, path] of [
      ["POST", `${company}/invitations`], ["DELETE", `${company}/invitations/1`], ["PUT", `${company}/members/1/roles`], ["PATCH", `${company}/members/1`],
      ["DELETE", `${company}/members/1`], ["POST", `${company}/transfer-ownership`], ["PATCH", company], ["POST", "/v1/orgs"], ["PATCH", "/v1/auth/me/avatar"],
      ["DELETE", "/v1/auth/me/avatar"], ["POST", "/v1/auth/password/change"], ["DELETE", "/v1/auth/sessions/s2"], ["POST", "/v1/auth/invitations/accept"],
    ] as const) await expect(api.call(path, { method, stepUp: true })).rejects.toEqual(expect.objectContaining({ code: "demo_account" }));
    expect(changes(server)).toEqual([]);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("a removed member stays, and the dialog says why", async () => {
    const { server, user } = await visit("owner");
    expect(screen.getByText(/You see everything that an Owner sees/)).toBeTruthy();
    await user.click(screen.getByRole("link", { name: "Team & Members" }));
    await user.click(await screen.findByRole("button", { name: "Actions for Max Member" }));
    await user.click(screen.getByRole("menuitem", { name: /Remove/ }));
    const dialog = screen.getByRole("alertdialog", { name: "Remove member" });
    await user.click(within(dialog).getByRole("button", { name: "Remove" }));
    expect(await within(dialog).findByText(SAID)).toBeTruthy();
    expect(changes(server)).toEqual([]);
  });

  it("the photo and the password have no controls", async () => {
    const { user } = await visit("admin");
    await user.click(screen.getByRole("link", { name: /Security & Sessions/ }));
    expect(await screen.findByText(/signs in with the same password/)).toBeTruthy();
    expect(screen.queryByLabelText("Current password")).toBeNull();
    await user.click(screen.getAllByRole("link", { name: /Profile/ })[0]!);
    expect(await screen.findByText(SAID)).toBeTruthy();
    expect(screen.queryByLabelText("Profile photo")).toBeNull();
    expect(screen.queryByRole("button", { name: /Upload Photo|Remove/ })).toBeNull();
  });

  it("the log says that an address is masked", async () => {
    const { server, user } = await visit("auditor");
    server.events.unshift(event(4, { ip: null, action: "auth.password_changed" }));
    await user.click(screen.getByRole("link", { name: "Audit Logs & 3D Chain" }));
    await user.click(await screen.findByRole("button", { name: "Password changed" }));
    expect(within(screen.getByRole("dialog", { name: "Event 4" })).getByText("Masked in the demo")).toBeTruthy();
  });

  it("the test request is still sent, because its refusal is the point", async () => {
    const { server, user } = await visit("member");
    await user.click(await screen.findByRole("button", { name: "Test Unauthorized Action" }));
    expect(await screen.findByText("Access Denied — Logged to Audit Chain")).toBeTruthy();
    expect(changes(server)).toEqual([`POST /v1/orgs/${COMPANY.id}/invitations`]);
  });

  it("the mark goes with the account", async () => {
    const { api } = await visit("owner");
    expect(api.getState().demo).toBe(true);
    await act(() => api.signOut());
    expect(api.getState().demo).toBe(false);
    await act(() => api.signIn({ email: "me@example.com", password: PASSWORD }));
    expect(api.getState().demo).toBe(false);
    await expect(api.call("/v1/auth/me/avatar", { method: "DELETE" })).resolves.toBeUndefined();
  });
});
