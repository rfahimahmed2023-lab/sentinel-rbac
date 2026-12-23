import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ROLE_GRANTS } from "../src/lib/permissions";
import { themeFor } from "../src/lib/theme";
import { bladeAngle, closedness } from "../src/three/aperture";
import { BEAM_AT, GATE_MS, OPEN_AT, stageAt } from "../src/three/fire";
import { event, fakeApi, GRANTS, PASSWORD } from "./fake-api";
import { open } from "./render";

const reducedMotion = () => vi.stubGlobal("matchMedia", (query: string) => ({ matches: query.includes("reduce") || query.startsWith("(min-width"), addEventListener: () => {}, removeEventListener: () => {} }));
const gate = () => screen.getByTestId("aperture");
const wait = (ms: number) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));

describe("the fire", () => {
  it("ignites, fires the beam, and only then opens the blades", () => {
    expect([0, BEAM_AT - 1, BEAM_AT, OPEN_AT - 1, OPEN_AT, GATE_MS].map(stageAt)).toEqual(["ignition", "ignition", "beam", "beam", "open", "open"]);
    const angle = (...args: Parameters<typeof closedness>) => bladeAngle(closedness(...args));
    for (const stage of ["ignition", "beam"] as const) expect(angle("open", 0, stage)).toBeGreaterThan(angle("idle"));
    expect(angle("open", 0, "open")).toBeLessThan(angle("idle"));
  });

  it("holds the sign-in page for the whole sequence", async () => {
    fakeApi({ signedIn: false });
    const { user } = await open("/login");
    await user.type(screen.getByLabelText("Email"), "me@example.com");
    await user.type(screen.getByLabelText("Password"), PASSWORD);
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    await waitFor(() => expect(gate().dataset.stage).toBe("ignition"), { interval: 10 });
    const start = performance.now();
    await waitFor(() => expect(gate().dataset.stage).toBe("beam"), { interval: 10 });
    await waitFor(() => expect(gate().dataset.stage).toBe("open"), { interval: 10 });
    expect(screen.queryByRole("heading", { name: "Overview" })).toBeNull();
    await screen.findByRole("heading", { name: "Overview" });
    expect(performance.now() - start).toBeGreaterThan(GATE_MS - 100);
  });

  it("does not make anyone wait who asked for less motion", async () => {
    reducedMotion();
    fakeApi({ signedIn: false });
    const { user } = await open("/login");
    await user.type(screen.getByLabelText("Email"), "me@example.com");
    await user.type(screen.getByLabelText("Password"), PASSWORD);
    const start = performance.now();
    await user.click(screen.getByRole("button", { name: "Sign in" }));
    await screen.findByRole("heading", { name: "Overview" });
    expect(performance.now() - start).toBeLessThan(OPEN_AT);
  });

  it("can be fired by hand on the start page and the overview, again and again", async () => {
    fakeApi();
    const { user, unmount } = await open("/");
    for (let i = 0; i < 2; i++) {
      await user.click(screen.getByRole("button", { name: "Fire Bifrost Pulse" }));
      expect(gate().dataset.stage).toBe("ignition");
    }
    await wait(GATE_MS + 700);
    expect(gate().dataset.stage).toBeUndefined();
    unmount();
    await (await open("/overview")).user.click(await screen.findByRole("button", { name: "Fire Bifrost Pulse" }));
    expect(gate().dataset.stage).toBe("ignition");
  });

  it("offers no pulse without motion", async () => {
    reducedMotion();
    fakeApi({ signedIn: false });
    await open("/");
    expect(screen.queryByRole("button", { name: "Fire Bifrost Pulse" })).toBeNull();
  });
});

describe("the start page", () => {
  it("leads to sign-in and registration, and straight in for someone signed in", async () => {
    const server = fakeApi({ signedIn: false });
    const { unmount } = await open("/");
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Every ActionVerified.Every GateGuarded.");
    const hrefs = (name: string) => screen.getAllByRole("link", { name }).map((link) => link.getAttribute("href"));
    expect(new Set(hrefs("Launch Console"))).toEqual(new Set(["/login"]));
    expect(new Set(hrefs("Create Workspace"))).toEqual(new Set(["/register"]));
    expect(server.calls.map((call) => call.path)).toEqual(["/v1/auth/refresh"]);
    unmount();
    fakeApi();
    await open("/");
    expect(new Set(hrefs("Launch Console"))).toEqual(new Set(["/overview"]));
  });

  it("shows exactly what each role may do", async () => {
    fakeApi({ signedIn: false });
    const { user } = await open("/");
    const cards = within(screen.getByRole("group", { name: "Role" }));
    for (const [role, held] of [["Owner", 11], ["Admin", 10], ["Auditor", 5], ["Member", 2]] as const) {
      const card = cards.getByRole("button", { name: new RegExp(`^${role}`) });
      expect(card.textContent).toContain(`${held} of 11`);
      await user.click(card);
      expect(within(screen.getByRole("list", { name: `What ${role} may do` })).getAllByRole("listitem")).toHaveLength(held);
      expect(screen.getAllByTestId("watermark").at(-1)!.textContent).toBe(role);
    }
  });

  it("copies the permissions the database seeds", () => {
    for (const role of ["owner", "admin", "auditor", "member"] as const) expect([...ROLE_GRANTS[role]].sort()).toEqual([...GRANTS[role]].sort());
    const sql = readFileSync("../drizzle/0002_security.sql", "utf8");
    const seeded = (role: string) => new RegExp(`'${role}'(?:::system_role)?, key FROM permissions([^;U]*)`).exec(sql)![1]!;
    const names = (text: string) => [...text.matchAll(/'([a-z.]+)'/g)].map((match) => match[1]).sort();
    expect(seeded("owner").trim()).toBe("");
    expect(seeded("admin")).toContain("key <> 'org.manage'");
    expect(names(seeded("auditor"))).toEqual([...ROLE_GRANTS.auditor].sort());
    expect(names(seeded("member"))).toEqual([...ROLE_GRANTS.member].sort());
  });
});

describe("sign-in and registration", () => {
  it("share one gate, which changes its colors, and say nothing while nothing happens", async () => {
    fakeApi({ signedIn: false });
    const { user } = await open("/login");
    const before = gate();
    expect(screen.getByRole("status").textContent).toBe("");
    expect(document.body.textContent).not.toContain("Waiting for you");
    await user.click(screen.getByRole("link", { name: "Create Account" }));
    expect(gate()).toBe(before);
    expect(before.dataset.warm).toBe("true");
    for (const proof of ["SHA-256 Verified", "RLS Isolated", "HMAC Anchored"]) expect(screen.getByText(proof)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Back to start page" }).getAttribute("href")).toBe("/");
  });
});

describe("the theme", () => {
  it("is light outside and dark inside, until one is picked for both", async () => {
    fakeApi();
    const { user, unmount } = await open("/");
    expect(document.documentElement.dataset.theme).toBe("light");
    unmount();
    const inside = await open("/overview");
    expect(document.documentElement.dataset.theme).toBe("dark");
    await user.click(await screen.findByRole("button", { name: "Switch to light theme" }));
    expect(document.documentElement.dataset.theme).toBe("light");
    expect(localStorage.getItem("heimdall.theme")).toBe("light");
    inside.unmount();
    await open("/audit");
    expect(document.documentElement.dataset.theme).toBe("light");
  });

  it("is set before the first paint by the same rule", () => {
    const early = readFileSync("public/theme.js", "utf8");
    for (const chosen of [null, "light", "dark", "nonsense"]) {
      for (const path of ["/", "/login", "/register", "/invitation", "/verify-email", "/overview", "/audit", "/team", "/loginx"]) {
        if (chosen) localStorage.setItem("heimdall.theme", chosen); else localStorage.removeItem("heimdall.theme");
        history.replaceState(null, "", path);
        new Function(early)();
        expect(document.documentElement.dataset.theme, `${chosen} ${path}`).toBe(themeFor(chosen, path));
      }
    }
  });

  it("turns the light crimson while tampering is known", async () => {
    const server = fakeApi();
    server.on("POST /audit-events/verify", () => ({ body: { valid: false, brokenAtSequence: 2, reason: "content_changed", expectedHash: "a".repeat(64), actualHash: "b".repeat(64), anchor: { status: "none" } } }));
    const { unmount } = await open("/overview");
    await screen.findByRole("heading", { name: "Tampering found" });
    expect(document.documentElement.dataset.mood).toBe("alert");
    unmount();
    expect(document.documentElement.dataset.mood).toBeUndefined();
  });
});

describe("the intro", () => {
  it("plays once per visit, lets the page work underneath, and leaves", async () => {
    fakeApi({ signedIn: false });
    const { unmount } = await open("/login");
    expect(screen.getByTestId("preloader").className).toContain("pointer-events-none");
    expect(screen.getByLabelText("Email")).toBeTruthy();
    await waitFor(() => expect(screen.queryByTestId("preloader")).toBeNull());
    unmount();
    await open("/login");
    expect(screen.queryByTestId("preloader")).toBeNull();
  });

  it("does not play for people who asked for less motion", async () => {
    reducedMotion();
    fakeApi({ signedIn: false });
    await open("/login");
    expect(screen.queryByTestId("preloader")).toBeNull();
  });
});

it("keeps the audit table to five columns, and everything else in the drawer", async () => {
  const server = fakeApi();
  server.events.splice(0, server.events.length, event(1, { severity: "warning", ip: "10.9.8.7" }));
  const { user } = await open("/audit");
  const table = within(await screen.findByRole("table"));
  expect(table.getAllByRole("columnheader").map((cell) => cell.textContent)).toEqual(["Time", "Action", "Actor", "Outcome", "Short hash"]);
  expect(table.queryByText("10.9.8.7")).toBeNull();
  await user.click(table.getByText("00000000…0001"));
  const drawer = within(screen.getByRole("dialog", { name: "Event 1" }));
  expect(drawer.getByText("10.9.8.7")).toBeTruthy();
  expect(drawer.getByText("0".repeat(63) + "1")).toBeTruthy();
});

it("still opens the old address of the team page", async () => {
  fakeApi();
  await open("/members");
  expect(await screen.findByRole("heading", { name: "Team & Members" })).toBeTruthy();
});

it("sets no text below 14 px", () => {
  const files = readdirSync("src", { withFileTypes: true, recursive: true }).filter((file) => /\.(tsx|css)$/.test(file.name)).map((file) => join(file.parentPath, file.name));
  const sizes = files.flatMap((path) => [...readFileSync(path, "utf8").matchAll(/(?:text-\[(?:clamp\()?|--text-[a-z]+: (?:clamp\()?|font-size: |font: \d+ )(\d+(?:\.\d+)?)px/g)].map((match) => Number(match[1])));
  expect(sizes.length).toBeGreaterThan(8);
  expect(Math.min(...sizes)).toBeGreaterThanOrEqual(14);
});
