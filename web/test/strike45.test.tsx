import { readFileSync } from "node:fs";
import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { newPassword } from "../../src/http/input";
import { FEWER_CLAMPS } from "../src/three/aperture";
import { forgetLinkToken, takeLinkToken } from "../src/lib/link-token";
import { PASSWORD_RULES } from "../src/ui/field";
import { DEMO, event, fakeApi, PASSWORD } from "./fake-api";
import { open } from "./render";

const met = () => within(screen.getByRole("list", { name: "Password rules" })).getAllByRole("listitem").map((item) => item.textContent!.endsWith(", met"));
afterEach(() => vi.unstubAllEnvs());

describe("the password rules", () => {
  it("are ticked off one by one, and hold the form back until all are met", async () => {
    const server = fakeApi({ signedIn: false });
    const { user } = await open("/register");
    await user.type(screen.getByLabelText("Your name"), "Me");
    await user.type(screen.getByLabelText("Company name"), "Mine");
    await user.type(screen.getByLabelText("Work email"), "me@example.com");
    const password = screen.getByLabelText<HTMLInputElement>("Password");
    expect(met()).toEqual([false, false, false, false, false]);
    const submit = () => user.click(screen.getByRole("button", { name: "Create company" }));
    for (const [typed, state] of [
      ["abc", [false, false, true, false, false]], ["D", [false, true, true, false, false]], ["9", [false, true, true, true, false]],
      ["!", [false, true, true, true, true]], ["12345678", [false, true, true, true, true]],
    ] as const) {
      await user.type(password, typed);
      expect(met()).toEqual(state);
      await submit();
    }
    expect(password.validationMessage).toBe("Still missing: at least 15 characters.");
    expect(server.sent("POST", "/register")).toHaveLength(0);
    await user.type(password, "x"); // The 15th.
    expect(met()).toEqual([true, true, true, true, true]);
    await submit();
    await waitFor(() => expect(server.sent("POST", "/register")).toHaveLength(1));
  });

  it("hold back a weak password in the change form too", async () => {
    const server = fakeApi();
    server.on("POST /v1/auth/password/change", () => ({ status: 204 }));
    const { user } = await open("/security");
    await user.type(await screen.findByLabelText("Current password"), PASSWORD);
    await user.type(screen.getByLabelText("New password"), "all-lowercase-letters");
    await user.click(screen.getByRole("button", { name: "Change password" }));
    expect(server.sent("POST", "/password/change")).toHaveLength(0);
    await user.type(screen.getByLabelText("New password"), "A1");
    await user.click(screen.getByRole("button", { name: "Change password" }));
    await waitFor(() => expect(server.sent("POST", "/password/change")).toHaveLength(1));
  });

  it("are the same here and in the API", () => {
    for (const password of ["", "Aa1!", "Heimdall!Demo2026", "heimdall!demo2026", "HEIMDALL!DEMO2026", "Heimdall!Demo-xyz", "Heimdall0Demo2026", "HeimdallDémo2026", "Heimdall Demo 2026", "Heimda\u0301llDemo2026", "ÄÖÜheimdall!2026"]) {
      expect([password, PASSWORD_RULES.every(({ test }) => test(password))]).toEqual([password, newPassword.safeParse(password).success]);
    }
  });

  it("are not asked of someone who signs in with an older password", async () => {
    const server = fakeApi({ signedIn: false });
    const { user } = await open("/login");
    expect(screen.queryByRole("list", { name: "Password rules" })).toBeNull();
    await user.type(screen.getByLabelText("Email"), "me@example.com");
    await user.type(screen.getByLabelText("Password"), "old and simple");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => expect(server.sent("POST", "/login")).toHaveLength(1));
  });

  it("are met by the demo password, which is the same in both places", () => {
    const shown = /VITE_DEMO_PASSWORD=(.+)/.exec(readFileSync(".env.development", "utf8"))![1]!;
    expect(newPassword.safeParse(shown).success).toBe(true);
    expect(readFileSync("../src/seed-demo.ts", "utf8")).toContain(`const PASSWORD = "${shown}"`);
  });
});

describe("after signing in", () => {
  const signIn = async (user: Awaited<ReturnType<typeof open>>["user"]) => {
    await user.type(screen.getByLabelText("Email"), "me@example.com");
    await user.type(screen.getByLabelText("Password"), PASSWORD);
    await user.click(screen.getByRole("button", { name: "Sign in" }));
  };

  it.each(["/audit?event=2", "/security", "/overview"])("comes the overview, also when %s was asked for", async (path) => {
    fakeApi({ signedIn: false });
    const { user } = await open(path);
    await screen.findByRole("heading", { name: "Enter the Gate." });
    await signIn(user);
    expect(await screen.findByRole("heading", { name: /^Chain/ })).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("comes the invitation, if the sign-in began there", async () => {
    fakeApi({ signedIn: false });
    history.replaceState(null, "", "/invitation#token=abc");
    takeLinkToken();
    const { user } = await open("/invitation");
    await user.click(await screen.findByRole("link", { name: "Sign in to accept" }));
    await signIn(user);
    expect(await screen.findByRole("button", { name: "Join company" })).toBeTruthy();
    forgetLinkToken();
  });

  it("stays on the page after a reload with a live session", async () => {
    fakeApi();
    await open("/security");
    expect(await screen.findByRole("heading", { name: "Active Sessions." })).toBeTruthy();
  });

  it.each([["member", "Welcome Back."], ["auditor", "Audit Chain."]])("as demo %s, the switcher leaves the audit log only if it must", async (role, heading) => {
    vi.stubEnv("VITE_DEMO_EMAIL", DEMO[2]!.email);
    vi.stubEnv("VITE_DEMO_PASSWORD", PASSWORD);
    vi.stubEnv("VITE_DEMO_ACCOUNTS", DEMO.map((one) => `${one.role}:${one.email}`).join(","));
    const server = fakeApi({ signedIn: false });
    server.events.unshift(event(4));
    const { api, user } = await open("/login");
    await act(() => api.signIn({ email: DEMO[0]!.email, password: PASSWORD }));
    await screen.findAllByRole("button", { name: "Viewing as: Owner" });
    await user.click(screen.getByRole("link", { name: "Audit Logs & 3D Chain" }));
    await user.click(screen.getAllByRole("button", { name: "Viewing as: Owner" })[0]!);
    await user.click(screen.getByRole("menuitem", { name: new RegExp(`^${role}`, "i") }));
    expect((await screen.findAllByRole("button", { name: new RegExp(`^Viewing as: ${role}`, "i") })).length).toBeGreaterThan(0);
    expect(await screen.findByRole("heading", { level: 1, name: heading })).toBeTruthy();
    expect(screen.queryByText(/does not include the audit log\. Ask/)).toBeNull();
  });
});

describe("the sign-in pages", () => {
  it.each(["/login", "/register"])("have the shutter of Strike 3 at %s, with the tabs", async (path) => {
    fakeApi({ signedIn: false });
    await open(path);
    const gate = screen.getByTestId("aperture");
    expect(gate.querySelectorAll(".gate-blade").length).toBeGreaterThan(8);
    expect(gate.querySelectorAll("ellipse")).toHaveLength(0);
    expect(gate.innerHTML).not.toContain("gate-beam");
    expect(FEWER_CLAMPS).toBe(6);
    expect(screen.getByRole("navigation", { name: "Sign in or create an account" })).toBeTruthy();
  });

  it("and the sessions page show nothing about whether the API is online", async () => {
    const server = fakeApi({ signedIn: false });
    const { unmount } = await open("/login");
    expect(screen.getByRole("link", { name: "Documentation" })).toBeTruthy();
    expect(screen.queryByText(/Status|online|operational/i)).toBeNull();
    unmount();
    const signedIn = fakeApi();
    await open("/security");
    await screen.findByText("Signed-in devices");
    expect(screen.queryByText(/operational|Checking the API/i)).toBeNull();
    for (const { calls } of [server, signedIn]) expect(calls.filter(({ path }) => path === "/health")).toEqual([]);
  });
});
