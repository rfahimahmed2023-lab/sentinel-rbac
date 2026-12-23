import { screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { createApiClient, unreachable } from "../src/api/client";
import { fakeApi, OTHER, PASSWORD, refusal } from "./fake-api";
import { open } from "./render";

describe("tokens", () => {
  it("live in memory only: nowhere in storage, cookies, the page, the address or the visible state", async () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem");
    const server = fakeApi({ signedIn: false });
    const { user, api } = await open("/login");
    await user.type(screen.getByLabelText("Email"), "me@example.com");
    await user.type(screen.getByLabelText("Password"), PASSWORD);
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    await screen.findByRole("heading", { name: "Chain Verified." });
    await api.confirmPassword(PASSWORD);

    expect(server.sent("GET", "/v1/auth/me")[0]!.headers.get("Authorization")).toMatch(/^Bearer access-\d+$/);
    const everything = [
      JSON.stringify({ ...localStorage }), JSON.stringify({ ...sessionStorage }), document.cookie, location.href,
      document.documentElement.outerHTML, JSON.stringify(api.getState()), JSON.stringify(api), JSON.stringify(setItem.mock.calls),
    ].join();
    for (const secret of ["access-", "step-up-secret", PASSWORD]) expect(everything).not.toContain(secret);
  });

  it("come back after a reload through the cookie, without asking for the password", async () => {
    const server = fakeApi();
    await open("/team");
    expect(await screen.findByRole("heading", { name: "Team & Members." })).toBeTruthy();
    const [refresh] = server.sent("POST", "/refresh");
    expect(refresh!.init).toMatchObject({ credentials: "include", keepalive: true });
    expect(server.sent("POST", "/login")).toEqual([]);
  });

  it("are renewed once when many requests find an expired token, and every request is repeated", async () => {
    const server = fakeApi();
    const { api } = await open();
    await screen.findByText("Max Member", {}, { timeout: 100 }).catch(() => undefined);
    const before = server.sent("POST", "/refresh").length;
    server.expireAccessTokens();
    const answers = await Promise.all(Array.from({ length: 5 }, () => api.call<{ user: object }>("/v1/auth/me")));
    expect(answers.every((answer) => answer.user)).toBe(true);
    expect(server.sent("POST", "/refresh").length - before).toBe(1);
  });

  it("are renewed before they expire", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const server = fakeApi();
    const api = createApiClient("http://api.test");
    await api.restore();
    vi.setSystemTime(Date.now() + 890_000);
    await api.call("/v1/auth/me");
    expect(server.sent("POST", "/refresh")).toHaveLength(2);
    expect(server.sent("GET", "/me")).toHaveLength(1);
  });

  it("are dropped when the session ends, and the person lands on the sign-in page", async () => {
    const server = fakeApi();
    const { api } = await open("/team");
    await screen.findByText("Max Member");
    server.endSession();
    await expect(api.call("/v1/auth/me")).rejects.toMatchObject({ code: "not_signed_in" });
    expect(await screen.findByRole("heading", { name: "Enter the Gate." })).toBeTruthy();
    expect(screen.queryByText("Max Member")).toBeNull();
    expect(api.getState()).toEqual({ status: "signed-out", organizationId: null, account: 0, steppedUpUntil: null });
  });

  it("survive a lost connection", async () => {
    fakeApi();
    const { api } = await open("/team");
    const working = fetch;
    vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));
    await expect(api.call("/v1/auth/me")).rejects.toEqual(unreachable());
    expect(api.getState().status).toBe("signed-in");
    vi.stubGlobal("fetch", working);
    await expect(api.call("/v1/auth/me")).resolves.toBeTruthy();
  });
});

describe("signing in", () => {
  it("returns to the page that was asked for", async () => {
    fakeApi({ signedIn: false });
    const { user } = await open("/team");
    await user.type(await screen.findByLabelText("Email"), "me@example.com");
    await user.type(screen.getByLabelText("Password"), PASSWORD);
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("heading", { name: "Team & Members." })).toBeTruthy();
  });

  it("counts down a lockout, for that address only, and blocks the button meanwhile", async () => {
    const server = fakeApi({ signedIn: false });
    server.on("POST /v1/auth/login", () => refusal(429, "too_many_attempts", "Too many attempts. Try again later.", { "Retry-After": "75" }));
    const { user } = await open("/login");
    await user.type(screen.getByLabelText("Email"), "me@example.com");
    await user.type(screen.getByLabelText("Password"), "guess");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    const button = await screen.findByRole<HTMLButtonElement>("button", { name: /Locked for 1:1\d/ });
    expect(button.disabled).toBe(true);
    expect(screen.getByRole("alert").textContent).toMatch(/try again in 1:1\d/);
    expect(screen.getByTestId("aperture").dataset.state).toBe("locked");
    await user.type(screen.getByLabelText("Email"), ".org");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Sign in" }).disabled).toBe(false);
  });

  it("explains the 15-character rule and a leaked password at the field, and keeps the form", async () => {
    const server = fakeApi({ signedIn: false });
    server.on("POST /v1/auth/register", () => refusal(400, "password_leaked", "Leaked."));
    const { user } = await open("/register");
    await user.type(screen.getByLabelText("Your name"), "Me");
    await user.type(screen.getByLabelText("Company name"), "Mine");
    await user.type(screen.getByLabelText("Work email"), "me@example.com");
    const password = screen.getByLabelText<HTMLInputElement>("Password");
    await user.type(password, "short");
    expect(screen.getByText(/At least 15 characters/).textContent).toContain("10 to go");
    await user.clear(password);
    await user.click(password);
    await user.paste("password1234567890"); // Pasting must work, for password managers.
    expect(password.value).toBe("password1234567890");
    await user.click(screen.getByRole("button", { name: "Create company" }));
    expect(await screen.findByText(/appears in known data leaks/)).toBeTruthy();
    expect(password.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByLabelText<HTMLInputElement>("Work email").value).toBe("me@example.com");
  });

  it("never shows what went wrong inside the server", async () => {
    const server = fakeApi({ signedIn: false });
    server.on("POST /v1/auth/login", () => refusal(500, "internal", "TypeError: x at /srv/app.js:1:2"));
    const { user } = await open("/login");
    await user.type(screen.getByLabelText("Email"), "me@example.com");
    await user.type(screen.getByLabelText("Password"), "x");
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Something went wrong on the server. Try again.");
    expect(document.body.textContent).not.toMatch(/TypeError|\/srv/);
  });
});

it("switches company with a token for the new one, and forgets the password check", async () => {
  const server = fakeApi();
  const { user, api } = await open("/team");
  await screen.findByText("Max Member");
  await api.confirmPassword(PASSWORD);
  expect(api.getState().steppedUpUntil).not.toBeNull();
  await user.click(screen.getByRole("button", { name: "Company: Northwind" }));
  await user.click(screen.getByRole("menuitem", { name: "Contoso" }));
  await waitFor(() => expect(server.calls.some((call) => call.path.startsWith(`/v1/orgs/${OTHER.id}/members`))).toBe(true));
  expect(api.getState()).toMatchObject({ organizationId: OTHER.id, steppedUpUntil: null });
});
