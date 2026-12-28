import { afterAll, describe, expect, it } from "vitest";
import { Browser, events, join, signUp } from "./auth-helpers.js";
import { CHECK, closeAll, errorCode, owner } from "./helpers.js";

afterAll(closeAll);

const PATH = "/auth/me/avatar";
const START = {
  png: Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), jpeg: Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
  webp: Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBPVP8 ")]),
};
const dataUrl = (type: string, bytes: Buffer) => `data:image/${type};base64,${bytes.toString("base64")}`;
const picture = (type: keyof typeof START, size = 600) => dataUrl(type, Buffer.concat([START[type], Buffer.alloc(size, 7)]));
const mine = async (browser: Browser) => (await browser.get("/auth/me")).body.user.avatarUrl as string | null;

describe("a profile picture", () => {
  it.each(["webp", "jpeg", "png"] as const)("is kept as %s, and shown to the person and their colleagues", async (type) => {
    const { browser, organizationId, userId } = await signUp();
    expect(await mine(browser)).toBeNull();
    const avatarUrl = picture(type);
    expect(await browser.send("PATCH", PATH, { avatarUrl })).toMatchObject({ status: 200, body: { avatarUrl } });
    expect(await mine(browser)).toBe(avatarUrl);
    await browser.stepUp();
    const colleague = await join(browser, "member");
    const { members } = (await colleague.browser.get(`/orgs/${organizationId}/members`)).body;
    expect(members.find((member: { userId: string }) => member.userId === userId).avatarUrl).toBe(avatarUrl);
    expect(members.find((member: { userId: string }) => member.userId === colleague.userId).avatarUrl).toBeNull();
  });

  it("may fill 64 KB with its data: URL, and not one character more", async () => {
    const { browser } = await signUp();
    const largest = Math.floor((64 * 1024 - "data:image/webp;base64,".length) / 4) * 3 - START.webp.length;
    expect((await browser.send("PATCH", PATH, { avatarUrl: picture("webp", largest) })).status).toBe(200);
    expect((await browser.send("PATCH", PATH, { avatarUrl: picture("webp", largest + 3) })).status).toBe(400);
    expect(await browser.send("PATCH", PATH, { avatarUrl: picture("webp", 200_000) })).toMatchObject({ status: 413, body: { error: { code: "too_large" } } });
    // The larger limit is for this one request. A password form still may not send 20 KB.
    expect((await browser.post("/auth/step-up", { password: "x".repeat(20_000) })).status).toBe(413);
  });

  it.each([
    ["SVG, which can carry a script", dataUrl("svg+xml", Buffer.from("<svg onload='alert(1)'/>"))],
    ["a web page", `data:text/html;base64,${Buffer.from("<script>alert(1)</script>").toString("base64")}`],
    ["a web page that calls itself a PNG", dataUrl("png", Buffer.from("<script>alert(1)</script>"))],
    ["a JPEG that calls itself a WebP", dataUrl("webp", Buffer.concat([START.jpeg, Buffer.alloc(60)]))],
    ["an address that would tell another server who is looking", "https://tracker.example/pixel.png"],
    ["a script address", "javascript:alert(1)"],
    ["more text after the picture", `${picture("png")}" onerror="alert(1)`],
    ["a line break after the picture", `${picture("png")}\n`],
    ["nothing", ""],
    ["no text at all", null],
  ])("refuses %s", async (_, avatarUrl) => {
    const { browser, organizationId } = await signUp();
    expect(await browser.send("PATCH", PATH, { avatarUrl })).toMatchObject({ status: 400, body: { error: { code: "invalid_request" } } });
    expect(await mine(browser)).toBeNull();
    expect(await events(organizationId, "identity.avatar_updated")).toEqual([]);
  });

  it("belongs to the person in the token: there is no way to name someone else", async () => {
    const [mallory, victim] = [await signUp(), await signUp()];
    for (const extra of [{ userId: victim.userId }, { id: victim.userId }]) {
      expect((await mallory.browser.send("PATCH", PATH, { avatarUrl: picture("png"), ...extra })).status).toBe(400);
    }
    expect((await mallory.browser.send("PATCH", `/auth/users/${victim.userId}/avatar`, { avatarUrl: picture("png") })).status).toBe(404);
    expect(await mine(victim.browser)).toBeNull();
    for (const [method, json] of [["PATCH", { avatarUrl: picture("png") }], ["DELETE", undefined]] as const) {
      expect((await new Browser().send(method, PATH, json)).status).toBe(401);
      expect((await victim.browser.send(method, PATH, json, { origin: "https://evil.example" })).status).toBe(403);
    }
  });

  it("is removed, and both changes are logged once, without the picture", async () => {
    const { browser, organizationId, userId } = await signUp();
    const avatarUrl = picture("jpeg", 996);
    await browser.send("PATCH", PATH, { avatarUrl });
    await browser.send("PATCH", PATH, { avatarUrl }); // Changes nothing.
    expect((await browser.send("DELETE", PATH)).status).toBe(204);
    expect((await browser.send("DELETE", PATH)).status).toBe(204);
    expect(await mine(browser)).toBeNull();
    const [updated, removed] = [await events(organizationId, "identity.avatar_updated"), await events(organizationId, "identity.avatar_removed")];
    expect(updated).toMatchObject([{ outcome: "success", actor_user_id: userId, target_id: userId, changes: { from: null, to: { type: "image/jpeg", bytes: 1000 } } }]);
    expect(removed).toMatchObject([{ outcome: "success", actor_user_id: userId, changes: { from: { type: "image/jpeg", bytes: 1000 }, to: null } }]);
    expect(JSON.stringify([updated, removed])).not.toContain("base64");
    expect((await browser.post(`/orgs/${organizationId}/audit-events/verify`)).body.valid).toBe(true);
  });

  it("changes at most 20 times an hour", async () => {
    const { browser } = await signUp();
    for (let i = 0; i < 20; i++) expect((await browser.send("PATCH", PATH, { avatarUrl: picture("png", 30 + i) })).status).toBe(200);
    const refused = await browser.send("PATCH", PATH, { avatarUrl: picture("png") });
    expect(refused.status).toBe(429);
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
  });

  it("is checked by the database as well", async () => {
    const { userId } = await signUp();
    const set = (url: string) => errorCode(owner.query("update users set avatar_url = $2 where id = $1", [userId, url]).catch((cause) => { throw Object.assign(new Error(), { cause }); }));
    expect(await set("https://tracker.example/pixel.png")).toBe(CHECK);
    expect(await set("data:image/svg+xml;base64,PHN2Zy8+")).toBe(CHECK);
    expect(await set(`data:image/png;base64,${"A".repeat(65536)}`)).toBe(CHECK);
    expect(await set(picture("png"))).toBeUndefined();
  });
});
