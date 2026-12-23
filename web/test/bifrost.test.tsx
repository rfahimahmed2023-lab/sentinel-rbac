import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { bladeAngle, closedness } from "../src/three/aperture";
import { type ChainBlock, sweepEnd } from "../src/three/chain";
import { event, fakeApi, GRANTS, PASSWORD, refusal } from "./fake-api";
import { open } from "./render";

const asked = vi.hoisted(() => new Set<string>());
vi.mock("../src/brand/art", () => {
  const ask = (name: string) => { asked.add(name); return undefined; };
  return { artImage: ask, artAnimation: ask, artTexture: ask };
});

const gate = () => screen.getByTestId("aperture");
const hold = (server: ReturnType<typeof fakeApi>, end: string) => {
  // Keeps one request waiting, to look at the page meanwhile.
  const real = globalThis.fetch;
  const { promise, resolve } = Promise.withResolvers<void>();
  vi.stubGlobal("fetch", async (url: string, init?: RequestInit) => { if (url.endsWith(end)) await promise; return real(url, init); });
  return { release: () => act(async () => resolve()), server };
};

describe("the gate", () => {
  it("moves one notch for each character, and opens a little at 15", async () => {
    fakeApi({ signedIn: false });
    const { user } = await open("/login");
    expect(gate().dataset).toMatchObject({ state: "idle", charge: "0" });
    await user.type(screen.getByLabelText("Password"), "1234567");
    expect(gate().dataset.charge).toBe("7");
    await user.type(screen.getByLabelText("Password"), "8901234567890");
    expect(gate().dataset.charge).toBe("15"); // It stops at 15, so it does not tell how long a long password is.
    expect(closedness("idle", 15)).toBeLessThan(closedness("idle", 14));
    expect(closedness("idle", 14)).toBe(closedness("idle", 0));
  });

  it("spins while the password is checked, and is open before the dashboard appears", async () => {
    const { release } = hold(fakeApi({ signedIn: false }), "/login");
    const { user } = await open("/login");
    await user.type(screen.getByLabelText("Email"), "me@example.com");
    await user.type(screen.getByLabelText("Password"), `${PASSWORD}{Enter}`);
    expect(gate().dataset.state).toBe("checking");
    await release();
    await waitFor(() => expect(gate().dataset.state).toBe("open"));
    expect(screen.getByText("Gate open")).toBeTruthy();
    expect(await screen.findByRole("heading", { name: /^Chain/ })).toBeTruthy();
  });

  it("shuts on a wrong password, and stays locked through a lockout", async () => {
    const server = fakeApi({ signedIn: false });
    const { user } = await open("/login");
    await user.type(screen.getByLabelText("Email"), "me@example.com");
    await user.type(screen.getByLabelText("Password"), "wrong{Enter}");
    await waitFor(() => expect(gate().dataset.state).toBe("denied"));
    server.on("POST /v1/auth/login", () => refusal(429, "too_many_attempts", "Too many attempts.", { "Retry-After": "60" }));
    await user.type(screen.getByLabelText("Password"), "wrong again{Enter}");
    await waitFor(() => expect(gate().dataset.state).toBe("locked"));
    expect(bladeAngle(closedness("locked"))).toBeGreaterThan(bladeAngle(closedness("idle")));
  });

  it("is armed after registration", async () => {
    fakeApi({ signedIn: false });
    const { user } = await open("/register");
    await user.type(screen.getByLabelText("Your name"), "Me");
    await user.type(screen.getByLabelText("Company name"), "Northwind");
    await user.type(screen.getByLabelText("Work email"), "me@example.com");
    await user.type(screen.getByLabelText("Password"), `${PASSWORD}{Enter}`);
    expect(await screen.findByText("Verification gate armed — check your inbox")).toBeTruthy();
    expect(gate().dataset.state).toBe("armed");
  });

  it("is an animated drawing where 3D is not possible", async () => {
    fakeApi({ signedIn: false });
    await open("/login");
    expect(document.documentElement.dataset.motion).toBe("full");
    const drawing = gate().querySelector("svg.gate")!;
    expect(drawing.hasAttribute("data-live")).toBe(true);
    expect(drawing.querySelectorAll(".gate-blade").length).toBeGreaterThanOrEqual(9);
  });
});

describe("the overview on arrival", () => {
  it("checks the chain by itself, once, and never says that it was not checked", async () => {
    const server = fakeApi();
    const { release } = hold(server, "/verify");
    const { user } = await open("/overview");
    const hero = within(await screen.findByRole("region", { name: "Chain integrity" }));
    expect(await hero.findByRole("heading", { name: "Chain Verifying." })).toBeTruthy();
    expect(gate().dataset.state).toBe("checking");
    await release();
    expect(await hero.findByRole("heading", { name: "Chain Verified." })).toBeTruthy();
    expect(gate().dataset.state).toBe("verified");
    expect(hero.getAllByText(/^\d+ ms$/)).toHaveLength(2);
    expect(document.body.textContent).not.toMatch(/not checked|never/i);

    await user.click(screen.getByRole("link", { name: "Team & Members" }));
    await user.click(screen.getByRole("link", { name: "Overview" }));
    await screen.findByRole("heading", { name: "Chain Verified." });
    expect(server.sent("POST", "/verify")).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Re-verify Chain" }));
    await waitFor(() => expect(server.sent("POST", "/verify")).toHaveLength(2));
  });

  it("falls back to the logged result when the limit stops the check, without an error nobody caused", async () => {
    const server = fakeApi();
    const valid = { valid: true, verifiedCount: 3, headHash: "a", anchor: { status: "matched", sequence: 3, anchoredAt: "2026-12-20T10:00:00Z" } };
    server.events.unshift(event(4, { action: "audit.chain_verified", changes: valid }));
    server.on("POST /audit-events/verify", () => refusal(429, "too_many_requests", "Too many checks."));
    const { user } = await open("/overview");
    expect(await screen.findByRole("heading", { name: "Chain Verified." })).toBeTruthy();
    expect(screen.queryByText("Too many checks.")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Re-verify Chain" }));
    expect(await screen.findByText("Too many checks.")).toBeTruthy(); // Asked for, so it is explained.
  });

  it("offers a Member only what the role allows, and asks the audit log for nothing", async () => {
    const server = fakeApi({ role: "member" });
    await open("/overview");
    const strip = within(await screen.findByRole("region", { name: "Live security" }));
    expect(strip.getByRole("link", { name: /Inspect RBAC Policy/ }).getAttribute("href")).toBe("/rbac");
    expect(strip.getAllByRole("button").map((card) => card.textContent)).toEqual([expect.stringContaining("Test Step-Up Auth")]);
    expect(server.calls.filter((call) => call.path.includes("audit-events"))).toEqual([]);
  });

  it("anchors for real, and checks again only if there was no anchor", async () => {
    const server = fakeApi();
    server.on("POST /audit-events/anchor", () => ({ body: { sequence: 4 } }));
    let anchored = false;
    server.on("POST /audit-events/verify", () => (anchored ? undefined : (anchored = true, { body: { valid: true, verifiedCount: 3, headHash: "a", anchor: { status: "none" } } })));
    const { user } = await open("/overview");
    await screen.findAllByText("Verified, not anchored");
    await user.click(screen.getByRole("button", { name: /^Anchor Chain Head/ }));
    expect(await screen.findByText("Anchored at event 4")).toBeTruthy();
    await waitFor(() => expect(screen.queryAllByText("Verified, not anchored")).toEqual([]));
    await user.click(screen.getByRole("button", { name: "Create Anchor" }));
    await waitFor(() => expect(server.sent("POST", "/anchor")).toHaveLength(2));
    expect(server.sent("POST", "/verify")).toHaveLength(2);
  });

  it("tests step-up with the real prompt, and the countdown starts in the top bar", async () => {
    const server = fakeApi();
    const { user } = await open("/overview");
    const card = await screen.findByRole("button", { name: /^Test Step-Up Auth/ });
    await user.click(card);
    await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Cancel" }));
    expect(server.sent("POST", "/step-up")).toEqual([]);
    await user.click(card);
    await user.type(within(screen.getByRole("alertdialog", { name: "Confirm your password" })).getByLabelText("Password"), `${PASSWORD}{Enter}`);
    await waitFor(() => expect(screen.getAllByText(/^[45]:\d\d$/)).toHaveLength(2)); // The top bar and the card.
    expect(card.textContent).toMatch(/Unlocked for [45]:\d\d/);
  });
});

describe("the ledger", () => {
  const longLog = () => {
    const server = fakeApi();
    server.events.splice(0, server.events.length, ...Array.from({ length: 60 }, (_, i) => event(60 - i, i === 59 ? { action: "auth.registered" } : {})));
    return server;
  };

  it("runs from event 1 to the newest, and says how many lie in between", async () => {
    longLog();
    await open("/audit");
    const chain = within(screen.getByRole("region", { name: "Hash chain" }));
    await chain.findByRole("button", { name: /^Event #1 / });
    expect(chain.getAllByRole("button", { name: /^Event/ }).map((block) => block.textContent)).toEqual(["#1 00000000", ...Array.from({ length: 9 }, (_, i) => `#${52 + i} 00000000`)]);
    expect(chain.getByText("50 events in between")).toBeTruthy();
  });

  it("names a block under the cursor, and opens it", async () => {
    fakeApi();
    const { user } = await open("/audit");
    const block = await screen.findByRole("button", { name: /^Event #2 / });
    await user.hover(block);
    expect(screen.getByTestId("hud").textContent).toBe("Event #2 • Signed in • 000000...0002");
    await user.unhover(block);
    expect(screen.getByTestId("hud").textContent).toBe("");
    await user.click(block);
    expect(screen.getByRole("dialog", { name: "Event 2" })).toBeTruthy();
  });

  it("sends the light down the blocks one after the other, and stops it at a broken one", async () => {
    const block = (state: ChainBlock["state"]): ChainBlock => ({ event: event(1), state, gap: 0 });
    expect(sweepEnd([block("verified"), block("verified")])).toBe(2);
    expect(sweepEnd([block("verified"), block("broken"), block("suspect")])).toBe(1);
    fakeApi();
    const { user } = await open("/audit");
    await user.click(await screen.findByRole("button", { name: "Verify Chain" }));
    const blocks = await screen.findAllByRole("button", { name: /^Event #\d \w+, verified$/ });
    expect(blocks.map((one) => one.querySelector<HTMLElement>(".block-light")!.style.animationDelay)).toEqual(["0s", "0.16s", "0.32s"]);
  });

  it("does not claim that a check covered the event that records it", async () => {
    const server = fakeApi();
    server.events.unshift(event(4, { action: "audit.chain_verified" }));
    const { user } = await open("/audit");
    await user.click(await screen.findByRole("button", { name: "Verify Chain" }));
    expect(await screen.findByText(/^Events up to 3 were checked/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Event #4 \w+, not checked$/ })).toBeTruthy();
  });
});

describe("the role matrix", () => {
  it("focuses a role and counts what it holds", async () => {
    fakeApi();
    const { user } = await open("/rbac");
    // Nothing is highlighted or dimmed until someone picks a role.
    expect(await screen.findByText(/^Select a role/)).toBeTruthy();
    const row = (permission: string) => screen.getByText(permission).closest("tr")!.className;
    expect(document.querySelectorAll("tr.opacity-45")).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: /^Owner/ }));
    expect(screen.getByText("Owner holds 11 of 11 permissions — 6 require Step-Up")).toBeTruthy();
    const admin = screen.getByRole("button", { name: /^Admin/ });
    await user.click(admin);
    expect(admin.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText(`Admin holds ${GRANTS.admin.length} of 11 permissions — 5 require Step-Up`)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: /^Member/ }));
    expect(screen.getByText("Member holds 2 of 11 permissions — none require Step-Up")).toBeTruthy();
    expect(row("members.remove")).toContain("opacity-45");
    expect(row("members.read")).not.toContain("opacity-45");
    await user.click(screen.getByRole("button", { name: /^Member/ }));
    expect(document.querySelectorAll("tr.opacity-45")).toHaveLength(0);
    expect(screen.getByText("Policy-locked · 4 fixed roles")).toBeTruthy();
    expect(document.body.textContent).not.toContain("Not built yet");
  });

  it("marks the row and the column under the cursor, and not after a tap", async () => {
    fakeApi();
    await open("/rbac");
    const cell = (await screen.findByText("members.remove")).closest("tr")!.querySelectorAll("td")[2]!;
    const point = (type: string, pointerType: string) => fireEvent(cell, Object.assign(new MouseEvent(type, { bubbles: true }), { pointerType }));
    point("pointerover", "touch");
    expect(document.querySelector("[data-cross]")).toBeNull();
    point("pointerover", "mouse");
    expect(document.querySelector("[data-cross]")).toBe(cell);
  });
});

it("looks for artwork under the agreed file names", async () => {
  fakeApi();
  const { user, unmount } = await open("/rbac");
  await screen.findByText("members.remove");
  await user.click(screen.getByRole("link", { name: "Audit Logs & 3D Chain" }));
  await user.click(await screen.findByRole("button", { name: "Verify Chain" }));
  await screen.findByText("Chain verified", { selector: "h2" });
  unmount();
  for (const name of ["heimdall-crest", "role-owner", "role-admin", "role-auditor", "role-member"]) expect(asked).toContain(name);
});
