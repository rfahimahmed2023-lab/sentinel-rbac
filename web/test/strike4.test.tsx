import { act, render, screen, waitFor, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { alertText } from "../src/lib/alerts";
import { isAlert } from "../src/lib/format";
import { closedness } from "../src/three/aperture";
import { Toast } from "../src/ui/toast";
import { COMPANY, DEMO, event, fakeApi, PASSWORD, refusal } from "./fake-api";
import { open } from "./render";

const account = (role: string) => DEMO.find((one) => one.role === role)!;
const NOW = () => new Date().toISOString();

function withDemo() {
  vi.stubEnv("VITE_DEMO_EMAIL", account("auditor").email);
  vi.stubEnv("VITE_DEMO_PASSWORD", PASSWORD);
  vi.stubEnv("VITE_DEMO_ACCOUNTS", DEMO.map(({ role, email }) => `${role}:${email}`).join(","));
}
/** The demo company, seen by one of its four people. */
async function openAs(role: string, path = "/overview") {
  const server = fakeApi({ signedIn: false });
  for (const { id, name, email, role } of DEMO) server.members.push({ ...server.members[1]!, id: `m-${id}`, userId: id, name, email, roles: [{ id: `role-${role}`, name: role[0]!.toUpperCase() + role.slice(1) }] });
  const view = await open("/login");
  await act(() => view.api.signIn({ email: account(role).email, password: PASSWORD }));
  await screen.findAllByRole("button", { name: /^Viewing as/ });
  if (path !== "/overview") await view.user.click(screen.getByRole("link", { name: path === "/audit" ? "Audit Logs & 3D Chain" : path }));
  return { server, ...view };
}
const switchTo = async (user: Awaited<ReturnType<typeof open>>["user"], role: string) => {
  await user.click(screen.getAllByRole("button", { name: /^Viewing as/ })[0]!);
  await user.click(screen.getByRole("menuitem", { name: new RegExp(`^${role}`) }));
};

afterEach(() => vi.unstubAllEnvs());

describe("the role switcher", () => {
  beforeEach(withDemo);

  it("lists the four demo people, and changes the person with one real sign-in", async () => {
    const { server, api, user } = await openAs("owner");
    await act(() => api.confirmPassword(PASSWORD));
    const before = server.calls.length;
    await user.click(screen.getAllByRole("button", { name: "Viewing as: Owner" })[0]!);
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(DEMO.map(({ role, name }) => expect.stringContaining(`${role[0]!.toUpperCase()}${role.slice(1)}${name}`) as unknown as string));
    await user.click(screen.getByRole("menuitem", { name: /^Member/ }));
    expect((await screen.findAllByRole("button", { name: "Viewing as: Member" })).length).toBeGreaterThan(0);
    const calls = server.calls.slice(before);
    expect(calls.filter(({ path }) => path === "/v1/auth/login").map(({ body }) => body)).toEqual([{ email: account("member").email, password: PASSWORD }]);
    // Everything on the page belongs to the new person: their rights, their navigation, and no confirmed password.
    expect(screen.queryByRole("link", { name: "Audit Logs & 3D Chain" })).toBeNull();
    expect(screen.getAllByText("Demo member").length).toBeGreaterThan(0);
    expect(api.getState().steppedUpUntil).toBeNull();
  });

  it("ends the session of the person before, with their own token", async () => {
    const { server, user } = await openAs("admin");
    await switchTo(user, "Auditor");
    await screen.findAllByRole("button", { name: "Viewing as: Auditor" });
    await waitFor(() => expect(server.sent("DELETE", "/sessions/s1")).toHaveLength(1));
    const [ended] = server.sent("DELETE", "/sessions/s1");
    const after = server.calls.filter(({ path }) => path === "/v1/auth/me").at(-1)!;
    expect(ended!.headers.get("Authorization")).not.toBe(after.headers.get("Authorization"));
  });

  it("asks nothing that the new role may not ask", async () => {
    const { server, user } = await openAs("owner", "/audit");
    await screen.findByRole("region", { name: "Hash chain" });
    const before = server.calls.length;
    await switchTo(user, "Member");
    expect((await screen.findAllByRole("button", { name: "Viewing as: Member" })).length).toBeGreaterThan(0);
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    const signedIn = server.calls.findIndex(({ path }, i) => i >= before && path === "/v1/auth/login");
    expect(server.calls.slice(signedIn).filter(({ path }) => /audit|roles|invitations/.test(path))).toEqual([]);
  });

  it("keeps the person when the sign-in fails, and says why", async () => {
    const { server, user } = await openAs("owner");
    server.on("POST /v1/auth/login", () => refusal(429, "too_many_attempts", "Too many attempts.", { "Retry-After": "30" }));
    await switchTo(user, "Admin");
    expect(await within(screen.getByRole("region", { name: "Demo" })).findByRole("alert")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Viewing as: Owner" }).length).toBeGreaterThan(0);
    expect(server.sent("DELETE", "/sessions/s1")).toHaveLength(0);
  });

  it("is not there for other accounts, nor without the demo settings", async () => {
    fakeApi();
    const { unmount } = await open("/overview");
    await screen.findByRole("heading", { name: "Chain Verified." });
    expect(screen.queryByRole("button", { name: /^Viewing as/ })).toBeNull();
    expect(screen.queryByRole("region", { name: "Demo" })).toBeNull();
    unmount();
    vi.unstubAllEnvs();
    fakeApi({ signedIn: false });
    const { api } = await open("/login");
    await act(() => api.signIn({ email: account("member").email, password: PASSWORD }));
    await screen.findByRole("heading", { name: "My Workspace." });
    expect(screen.queryByRole("button", { name: /^Viewing as|Test Unauthorized/ })).toBeNull();
  });
});

describe("the forbidden test request", () => {
  beforeEach(withDemo);

  it.each([["owner", false], ["admin", false], ["auditor", true], ["member", true]])("as %s: offered is %s", async (role, offered) => {
    const { server } = await openAs(role);
    await waitFor(() => expect(server.sent("GET", "/me/permissions").length).toBeGreaterThan(0));
    if (offered) expect(await screen.findByRole("button", { name: "Test Unauthorized Action" })).toBeTruthy();
    else expect(screen.queryByRole("button", { name: "Test Unauthorized Action" })).toBeNull();
    expect(server.sent("POST", "/invitations")).toHaveLength(0);
  });

  it("is refused for real, says so, and is waiting at the bell of the Owner", async () => {
    const { server, user } = await openAs("member");
    await user.click(await screen.findByRole("button", { name: "Test Unauthorized Action" }));
    const toast = await screen.findByText("Access Denied — Logged to Audit Chain");
    expect(server.sent("POST", "/invitations").map(({ body }) => body)).toEqual([{}]); // Nobody could be invited with this.
    expect(screen.queryByTestId("alert-count")).toBeNull(); // A Member has no bell.
    await user.click(within(toast.closest<HTMLElement>("[role=alert]")!).getByRole("button", { name: "See the alert as Owner" }));
    expect((await screen.findByTestId("alert-count")).textContent).toBe("1");
    await user.click(screen.getByRole("button", { name: "Security alerts, 1 new" }));
    const feed = await screen.findByRole("dialog", { name: "Security Alerts" });
    expect(await within(feed).findByText("Demo member tried to invite a person. The server refused.")).toBeTruthy();
    await user.click(within(feed).getAllByRole("button", { name: /^Inspect in 3D Chain/ })[0]!);
    expect(await screen.findByRole("dialog", { name: "Event 4" })).toBeTruthy();
    expect(screen.queryByTestId("alert-count")).toBeNull();
  });

  it("does not claim a refusal that did not happen", async () => {
    const { server, user } = await openAs("auditor");
    server.on("POST /invitations", () => refusal(500, "internal", "Something went wrong."));
    await user.click(await screen.findByRole("button", { name: "Test Unauthorized Action" }));
    expect(await screen.findByText("No refusal this time")).toBeTruthy();
    expect(screen.queryByText(/Access Denied/)).toBeNull();
  });
});

describe("the alert bell", () => {
  it.each([["owner", true], ["admin", true], ["auditor", true], ["member", false]] as const)("as %s: shown is %s", async (role, shown) => {
    const server = fakeApi({ role });
    await open("/profile");
    await screen.findByRole("region", { name: "Profile & Identity" });
    if (shown) expect(await screen.findByRole("button", { name: /^Security alerts/ })).toBeTruthy();
    else {
      expect(screen.queryByRole("button", { name: /^Security alerts/ })).toBeNull();
      expect(server.calls.filter(({ path }) => path.includes("audit"))).toEqual([]);
    }
  });

  it("counts the alerts of the last day until they have been seen", async () => {
    const server = fakeApi();
    // By another person than in the other tests, as the page remembers who has seen what.
    server.on("GET /v1/auth/me", () => ({ body: { user: { id: "bell", email: "bell@example.com", name: "Bell", avatarUrl: null }, organizations: [COMPANY], activeOrganizationId: COMPANY.id } }));
    server.events.unshift(event(6, { createdAt: NOW() }), event(5, { action: "auth.login_failed", outcome: "failure", actorId: null, targetType: "user", targetId: "max", createdAt: NOW() }), event(4, { action: "audit.chain_broken", severity: "critical", createdAt: NOW() }));
    const { user } = await open("/profile");
    expect((await screen.findByTestId("alert-count")).textContent).toBe("2"); // Event 3 is old, and 6 is no alert.
    await user.click(screen.getByRole("button", { name: "Security alerts, 2 new" }));
    const feed = within(await screen.findByRole("dialog", { name: "Security Alerts" }));
    expect(feed.getAllByRole("listitem")).toHaveLength(3);
    expect(feed.getAllByText("New")).toHaveLength(3);
    expect(feed.getByText("Max Member had a failed sign-in.")).toBeTruthy();
    await user.click(feed.getByRole("button", { name: "Close" }));
    expect(screen.getByRole("button", { name: "Security alerts" })).toBeTruthy();
    expect(screen.queryByTestId("alert-count")).toBeNull();
  });

  it("looks again every 15 seconds, but never renews a session or goes on after a refusal", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const server = fakeApi();
    const { api } = await open("/profile");
    await screen.findByRole("button", { name: /^Security alerts/ });
    const asked = () => server.sent("GET", "/audit-events").length;
    const start = asked();
    await act(() => vi.advanceTimersByTimeAsync(15_500));
    expect(asked()).toBe(start + 1);
    const fresh = vi.spyOn(api, "isFresh").mockReturnValue(false);
    await act(() => vi.advanceTimersByTimeAsync(31_000));
    expect(asked()).toBe(start + 1);
    fresh.mockRestore();
    server.on("GET /audit-events", () => refusal(403, "forbidden"));
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(asked()).toBe(start + 2);
  });

  it("speaks plainly, and never repeats text from the log", () => {
    const denied = (changes: Record<string, unknown>) => alertText(event(1, { action: "access.denied", outcome: "denied", severity: "warning", changes }), "Ann");
    expect(denied({ permission: "roles.assign" })).toBe("Ann tried to change someone’s role. The server refused.");
    expect(denied({ reason: "last_owner" })).toBe("Ann tried to take away the last Owner. The server refused.");
    for (const evil of ["<img src=x>", "constructor", "__proto__", "toString"]) expect(denied({ permission: evil, reason: evil })).toBe("Ann tried something the server does not allow. The server refused.");
    expect([event(1), event(2, { severity: "warning" }), event(3, { outcome: "failure" })].map(isAlert)).toEqual([false, true, true]);
  });
});

describe("the message in the corner", () => {
  it("lies outside of the bar it came from, and leaves by itself", () => {
    vi.useFakeTimers();
    const onClose = vi.fn();
    const { container } = render(<Toast icon={null} title="Hello" onClose={onClose} />);
    expect(container.contains(screen.getByRole("alert"))).toBe(false);
    act(() => { vi.advanceTimersByTime(8_900); });
    expect(onClose).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(200); });
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe("the pages", () => {
  it("keep the profile and the sessions apart", async () => {
    fakeApi();
    const { user } = await open("/security");
    expect(await screen.findByRole("heading", { level: 1, name: "Active Sessions." })).toBeTruthy();
    expect(screen.queryByLabelText("Profile photo")).toBeNull();
    await user.click(screen.getByRole("link", { name: "Profile & Identity" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Profile & Identity." })).toBeTruthy();
    const card = within(screen.getByRole("region", { name: "Profile & Identity" }));
    for (const text of ["Me Myself", "me@example.com", "Owner"]) expect(card.getAllByText(text).length).toBeGreaterThan(0);
    expect(within(screen.getByRole("region", { name: "Company memberships" })).getByText(COMPANY.name)).toBeTruthy();
    expect(screen.queryByLabelText("Current password")).toBeNull();
    await user.click(screen.getByRole("button", { name: /your account$/ }));
    expect(screen.getByRole("menuitem", { name: /Profile & Identity/ })).toBeTruthy();
  });

  it("switch between signing in and registering with the tabs of the card alone", async () => {
    fakeApi({ signedIn: false });
    const { user } = await open("/login");
    const tabs = screen.getByRole("navigation", { name: "Sign in or create an account" });
    expect(within(tabs).getAllByRole("link").map((link) => link.textContent)).toEqual(["Sign In", "Create Account"]);
    expect(screen.queryByText(/New to Heimdall/)).toBeNull();
    await user.click(within(tabs).getByRole("link", { name: "Create Account" }));
    expect(await screen.findByRole("heading", { name: "Create your Company." })).toBeTruthy();
    expect(tabs.isConnected).toBe(true); // The same element, so the glass can slide.
    expect(within(tabs).getByRole("link", { current: "page" }).textContent).toBe("Create Account");
    expect(tabs.querySelectorAll(".liquid-pill-thumb")).toHaveLength(1);
  });

  it("show the brand lines of the start page, and open what the footer promises", async () => {
    fakeApi({ signedIn: false });
    const { user } = await open("/");
    for (const text of ["ENTERPRISE ZERO-TRUST PLATFORM", "HEIMDALL // ZERO TRUST PROTOCOL // ARCHITECTURE", "Heimdall · Zero-Trust Reference Architecture · 2026"]) expect(screen.getByText(text)).toBeTruthy();
    expect(document.body.textContent).toContain("ZERO-TRUST REFERENCE ARCHITECTURE · PEP / PDP · SHA-256 · RLS");
    for (const name of ["Privacy", "Terms"]) {
      await user.click(screen.getByRole("button", { name }));
      const sheet = await screen.findByRole("dialog", { name });
      await user.click(within(sheet).getByRole("button", { name: "Close" }));
    }
    expect(document.querySelector('a[href="#"], a:not([href])')).toBeNull();
  });

  it("move the chain back into view when an alert is opened from further down", async () => {
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    fakeApi();
    await open("/audit?event=2");
    await screen.findByRole("dialog", { name: "Event 2" });
    expect(scrolled).toHaveBeenCalled();
    delete (Element.prototype as Partial<Element>).scrollIntoView;
  });
});

describe("the look", () => {
  const css = readFileSync("src/styles.css", "utf8");
  it("has the glass as it was asked for", () => {
    for (const part of ["blur(22px) saturate(185%)", "rgb(255 255 255 / 0.68)", "rgb(255 255 255 / 0.18)", ".liquid-glass", ".liquid-pill-track", ".liquid-pill-thumb", "#b58e4c", "#e5b45c"]) expect(css.toLowerCase()).toContain(part);
  });
  it("keeps the sign-in portal open, and shuts it only on a refusal", () => {
    expect(closedness("idle", 0, null, "portal")).toBeLessThan(-1);
    for (const state of ["denied", "locked"] as const) expect(closedness(state, 0, null, "portal")).toBeGreaterThan(closedness("idle", 0, null, "portal"));
  });
});
