import { readFileSync } from "node:fs";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { CREST } from "../src/brand/brand-logo";
import { squarePicture } from "../src/lib/picture";
import { simulateTamper } from "../src/lib/tamper";
import { initials, UserAvatar } from "../src/ui/user-avatar";
import { event, fakeApi, PASSWORD } from "./fake-api";
import { open } from "./render";

const PICTURE = "data:image/webp;base64,UklGRgAAAABXRUJQ";
const offline = () => vi.stubGlobal("fetch", () => Promise.reject(new TypeError("Failed to fetch")));

describe("clicks and routing", () => {
  it("keeps the gate below the text and the buttons of the start page", async () => {
    fakeApi({ signedIn: false });
    await open("/");
    const text = screen.getByRole("heading", { level: 1 }).closest<HTMLElement>(".z-20")!;
    for (const name of ["Launch Console", "Create Workspace"]) expect(within(text).getByRole("link", { name })).toBeTruthy();
    expect(screen.getByTestId("aperture").closest(".pointer-events-none")).toBeTruthy();
    expect(screen.getByTestId("gate-target").className).toMatch(/\bz-10\b/);
    expect(screen.getByTestId("gate-target").className).toContain("pointer-events-auto");
  });

  it("keeps the pulse button of the overview above the gate's own click area", async () => {
    fakeApi();
    await open("/overview");
    expect((await screen.findByTestId("gate-target")).className).toMatch(/\bz-10\b/);
    expect(screen.getByRole("button", { name: "Fire Bifrost Pulse" }).closest(".z-20")).toBeTruthy();
  });

  it("never moves a button while it is pressed", () => {
    const css = readFileSync("src/styles.css", "utf8");
    const cta = css.slice(css.indexOf("@utility cta"), css.indexOf("\n}", css.indexOf("@utility cta")));
    expect(cta).toContain("&:active");
    expect(cta).not.toMatch(/transform|translate|scale/);
  });

  it.each([["/login", "Enter the Gate."], ["/register", "Create your Company."]])("shows %s while the server cannot be reached", async (path, heading) => {
    offline();
    await open(path);
    expect(screen.getByRole("heading", { level: 1, name: heading })).toBeTruthy();
    expect(screen.getByLabelText("Password")).toBeTruthy();
    expect((await screen.findAllByText(/cannot be reached/)).length).toBeGreaterThan(0);
  });

  it("has no 2D switch, and no search button in the corner, but the shortcut works", async () => {
    fakeApi();
    const { user } = await open("/overview");
    await screen.findByRole("heading", { name: "Chain Verified." });
    expect(screen.queryByRole("button", { name: /2D|3D|reduced motion/i })).toBeNull();
    const search = screen.getByRole("button", { name: /^Search audit logs, hashes, actors/ });
    expect(search.closest("header")).toBeTruthy();
    await user.keyboard("{Meta>}k{/Meta}");
    expect(within(screen.getByRole("dialog")).queryByText(/2D/)).toBeNull();
  });

  it("finds people and events, and opens their trail in the audit log", async () => {
    const server = fakeApi();
    const id = "33333333-3333-4333-8333-333333333333";
    server.members[2] = { ...server.members[2]!, userId: id };
    server.events[1] = event(2, { hash: "beef".padEnd(64, "0") });
    const { user } = await open("/overview");
    await screen.findByRole("heading", { name: "Chain Verified." });
    await user.click(screen.getByRole("button", { name: /^Search audit logs/ }));
    await user.type(screen.getByRole("combobox"), "beef");
    await user.click(await screen.findByRole("option", { name: /#2/ }));
    expect(await screen.findByRole("dialog", { name: "Event 2" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Close" }));
    await user.keyboard("{Control>}k{/Control}");
    await user.type(screen.getByRole("combobox"), "Max");
    await user.click(await screen.findByRole("option", { name: /Max Member/ }));
    await waitFor(() => expect(server.calls.some((call) => call.path.includes(`actorId=${id}`))).toBe(true));
  });
});

it("draws the same crest in the page, the browser tab and the art folder", () => {
  const drawn = (path: string) => [...readFileSync(path, "utf8").matchAll(/ d="([^"]+)"/g)].map((match) => match[1]);
  for (const path of ["public/favicon.svg", "src/brand/art/heimdall-crest.svg"]) for (const part of Object.values(CREST).flat()) expect(drawn(path)).toContain(part);
});

describe("the live demo", () => {
  it("is not offered where no demo account is set", async () => {
    fakeApi({ signedIn: false });
    await open("/login");
    expect(screen.queryByRole("button", { name: "Explore Live Demo" })).toBeNull();
  });

  it("opens the demo company with one click, and explains a missing one", async () => {
    vi.stubEnv("VITE_DEMO_EMAIL", "demo@heimdall.example");
    vi.stubEnv("VITE_DEMO_PASSWORD", "not seeded");
    const server = fakeApi({ signedIn: false });
    const { user } = await open("/");
    await user.click(screen.getByRole("button", { name: "Explore Live Demo" }));
    expect(await screen.findByText(/npm run demo:seed/)).toBeTruthy();
    vi.stubEnv("VITE_DEMO_PASSWORD", PASSWORD);
    await user.click(screen.getByRole("button", { name: "Explore Live Demo" }));
    expect(await screen.findByRole("heading", { name: /^Chain/ })).toBeTruthy();
    expect(server.sent("POST", "/login").at(-1)!.body).toMatchObject({ email: "demo@heimdall.example" });
    vi.unstubAllEnvs();
  });
});

describe("the tamper simulation", () => {
  it("finds a forged copy with real hashes", async () => {
    const events = [1, 2, 3, 4].map((n) => event(n));
    for (const sequence of [1, 3, 4]) expect(await simulateTamper(events, sequence)).toMatchObject({ caughtAt: sequence });
    expect(events).toEqual([1, 2, 3, 4].map((n) => event(n)));
  });

  it("breaks one core, says so, asks the server for nothing, and puts everything back", async () => {
    const server = fakeApi();
    const { user } = await open("/audit");
    await user.click(await screen.findByRole("button", { name: "Verify Chain" }));
    const chain = within(screen.getByRole("region", { name: "Hash chain" }));
    await chain.findByRole("heading", { name: "Chain verified" });
    const states = () => chain.getAllByRole("button", { name: /^Event/ }).map((core) => core.dataset.state);
    const before = server.calls.length;
    await user.click(chain.getByRole("button", { name: "Simulate Tamper" }));
    expect((await chain.findByRole("heading", { name: /^Tamper detected/ })).textContent).toMatch(/^Tamper detected: Hash mismatch caught at #2 in \d+(\.\d)? ms$/);
    expect(states()).toEqual(["verified", "broken", "suspect"]);
    expect(chain.getByText(/^In this browser simulation,/).textContent).toContain("The real chain: chain verified.");
    expect(document.documentElement.dataset.mood).toBeUndefined(); // No false alarm anywhere else.
    await user.click(chain.getByRole("button", { name: "Restore Intact Chain" }));
    expect(states()).toEqual(["verified", "verified", "verified"]);
    expect(server.calls.length).toBe(before);
  });

  it("does not cover up a real break", async () => {
    const server = fakeApi();
    server.on("POST /audit-events/verify", () => ({ body: { valid: false, brokenAtSequence: 2, reason: "content_changed", expectedHash: "a".repeat(64), actualHash: "b".repeat(64), anchor: { status: "none" } } }));
    const { user } = await open("/audit");
    await user.click(await screen.findByRole("button", { name: "Verify Chain" }));
    await screen.findByRole("heading", { name: "Tampering found" });
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Simulate Tamper" }).disabled).toBe(true);
  });
});

it("calls a row verified only if the last check covered it", async () => {
  const server = fakeApi();
  server.events.unshift(event(4));
  const { user } = await open("/audit");
  const statuses = () => within(screen.getByRole("table")).getAllByRole("row").slice(1).map((row) => row.lastElementChild!.textContent);
  await screen.findByRole("table");
  expect(statuses()[0]).toContain("Not checked");
  await user.click(screen.getByRole("button", { name: "Verify Chain" }));
  await waitFor(() => expect(statuses().map((text) => text!.startsWith("Verified"))).toEqual([false, true, true, true]));
  expect(screen.getByText("3 verified events · 0 errors detected")).toBeTruthy();
});

it("compares two roles", async () => {
  fakeApi();
  const { user } = await open("/rbac");
  await user.click(await screen.findByRole("button", { name: "Compare 2 Roles" }));
  await user.click(within(screen.getByRole("group", { name: "Role A" })).getByRole("button", { name: "Auditor" }));
  await user.click(within(screen.getByRole("group", { name: "Role B" })).getByRole("button", { name: "Member" }));
  const held = (name: string) => within(screen.getByRole("region", { name })).queryAllByRole("listitem").map((item) => item.querySelector(".data")!.textContent);
  expect(held("Only in A")).toEqual(["roles.read", "audit.read", "audit.export"]);
  expect(held("Only in B")).toEqual([]);
  expect(held("Shared")).toEqual(["org.read", "members.read"]);
});

describe("profile photos", () => {
  it("shows a small embedded picture, and initials for everything else", () => {
    expect(["Fahim Ahmed Rafi", "Cher", "  ", "Åsa Öberg"].map(initials)).toEqual(["FR", "CH", "?", "ÅÖ"]);
    const { container, rerender } = render(<UserAvatar name="Fahim Ahmed Rafi" url={PICTURE} />);
    expect(container.querySelector("img")!.src).toBe(PICTURE);
    // Another server's address would tell that server who is looking, and SVG can carry more than a picture.
    for (const url of [null, "https://evil.example/x.png", "javascript:alert(1)", "data:image/svg+xml;base64,PHN2Zz4=", "data:text/html;base64,PGI+"]) {
      rerender(<UserAvatar name="Fahim Ahmed Rafi" url={url} />);
      expect(container.querySelector("img")).toBeNull();
      expect(screen.getByTestId("avatar").dataset.initials).toBe("FR");
    }
  });

  it("are cropped to a small square before they are sent, then shown everywhere, and can be removed", async () => {
    const drawImage = vi.fn();
    const context = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ fillRect() {}, drawImage } as never);
    const toBlob = vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((done, type, quality) => done(new Blob([new Uint8Array(quality! > 0.6 ? 60_000 : 900)], { type: type! })));
    vi.stubGlobal("createImageBitmap", async () => ({ width: 1600, height: 1000, close() {} }));
    const server = fakeApi();
    server.on("GET /api/v2/ems/members", () => ({ body: { next: null, members: [{ membershipId: "m-me", userId: "me", name: "Me Myself", email: "me@example.com", department: "executive", workspaceTier: "leadership", status: "active", offboardedAt: null, isMe: true }] } }));
    const { user } = await open("/profile");
    const card = within(await screen.findByRole("region", { name: "Profile & Identity" }));
    await card.findByText("Me Myself");
    expect(card.queryByRole("button", { name: "Remove" })).toBeNull();
    await user.upload(await card.findByLabelText("Profile photo"), new File(["x"], "me.png", { type: "image/png" }));
    await waitFor(() => expect(server.sent("PATCH", "/m-me/identity")).toHaveLength(1));
    expect(drawImage.mock.calls[0]!.slice(1)).toEqual([300, 0, 1000, 1000, 0, 0, 256, 256]);
    const sent = server.sent("PATCH", "/m-me/identity")[0]!.body!.avatarUrl as string;
    expect(sent).toMatch(/^data:image\/webp;base64,/);
    expect(sent.length).toBeLessThan(2000); // The first tries were too large.
    await waitFor(() => expect(document.querySelectorAll(`img[src="${sent}"]`)).toHaveLength(2)); // Card and sidebar.
    await user.click(card.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(document.querySelectorAll("img[data-testid=avatar]")).toHaveLength(0));
    expect(server.sent("PATCH", "/m-me/identity")[1]!.body).toEqual({ avatarUrl: null });

    fireEvent.drop(screen.getByRole("region", { name: "Profile & Identity" }), { dataTransfer: { types: ["Files"], files: [new File(["x"], "notes.pdf", { type: "application/pdf" })] } });
    expect(await screen.findByText(/^Choose a picture, such as/)).toBeTruthy();
    context.mockRestore();
    toBlob.mockRestore();
  });

  it("never sends more than the server takes", async () => {
    const context = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({ fillRect() {}, drawImage() {} } as never);
    const toBlob = vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((done, type) => done(new Blob([new Uint8Array(47 * 1024)], { type: type! })));
    vi.stubGlobal("createImageBitmap", async () => ({ width: 10, height: 10, close() {} }));
    const file = new File(["x"], "me.png", { type: "image/png" });
    expect((await squarePicture(file)).length).toBeLessThanOrEqual(64 * 1024);
    toBlob.mockImplementation((done, type) => done(new Blob([new Uint8Array(48 * 1024)], { type: type! })));
    await expect(squarePicture(file)).rejects.toThrow("stays too large");
    context.mockRestore();
    toBlob.mockRestore();
  });
});
