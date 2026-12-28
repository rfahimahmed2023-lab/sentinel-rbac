import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { takeLinkToken, linkToken } from "../src/lib/link-token";
import { visible } from "../src/lib/format";
import { contentSecurityPolicy } from "../vite.config";
import { event, fakeApi } from "./fake-api";
import { open } from "./render";

const ATTACK = `<img src=x onerror="window.pwned=1"><script>window.pwned=1</script>`;

describe("hostile text", () => {
  it("stays text in every field of the event inspector", async () => {
    const server = fakeApi();
    server.events.splice(0, server.events.length, event(1, {
      userAgent: ATTACK, targetType: ATTACK, targetId: ATTACK, requestId: ATTACK, changes: { [ATTACK]: ATTACK, nested: { url: "javascript:window.pwned=1" } },
    }));
    const { user } = await open("/audit");
    await user.click(await screen.findByRole("button", { name: "Signed in" }));
    const drawer = screen.getByRole("dialog", { name: "Event 1" });
    expect(within(drawer).getAllByText(ATTACK).length).toBeGreaterThan(1);
    expect(within(drawer).getByLabelText("event details", { selector: "pre" }).textContent).toContain("onerror");
    expect(document.querySelectorAll("img:not([src$='.svg']), script, a[href^='javascript']")).toHaveLength(0);
    expect(window).not.toHaveProperty("pwned");
  });

  it("stays text in names, emails and server messages", async () => {
    const server = fakeApi();
    server.members[2]!.name = ATTACK;
    server.members[2]!.email = `"${ATTACK}"@example.com`;
    await open("/team");
    expect(await screen.findByText(ATTACK)).toBeTruthy();
    expect(document.querySelectorAll("img:not([src$='.svg']), script")).toHaveLength(0);
  });

  it("cannot hide or reorder itself with invisible characters", () => {
    expect(visible("safe\u202Egnp.exe\u200B\u0007")).toBe("safe\\u{202e}gnp.exe\\u{200b}\\u{7}");
    expect(visible("Tomás 日本")).toBe("Tomás 日本");
  });
});

describe("the source", () => {
  const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && /\.(tsx?|html)$/.test(entry.name)).map((entry) => join(entry.parentPath, entry.name));
  const source = [...files("src"), "index.html"].map((path) => [path, readFileSync(path, "utf8")] as const);

  it.each([
    ["raw HTML or code from text", /dangerouslySetInnerHTML|\b(inner|outer)HTML\b|insertAdjacentHTML|document\.write|\beval\s*\(|new Function/],
    ["browser databases or cookies", /indexedDB|document\.cookie/],
    ["logging", /console\.|debugger/],
    ["blocked pasting", /onPaste/],
    ["100vh, which phones get wrong", /h-screen|100vh/],
  ])("has no %s", (_, pattern) => {
    expect(source.filter(([, text]) => pattern.test(text)).map(([path]) => path)).toEqual([]);
  });

  it("stores the theme, the sound setting and that the intro was seen, and reads four public settings", () => {
    const using = (storage: string) => source.filter(([, text]) => text.includes(storage)).map(([path]) => path).sort();
    expect(using("localStorage")).toEqual([join("src", "lib", "sound.ts"), join("src", "lib", "theme.tsx")]);
    expect(using("sessionStorage")).toEqual([join("src", "shell", "preloader.tsx")]);
    const keys = source.flatMap(([, text]) => text.match(/const KEY = "[^"]+"/g) ?? []).sort();
    expect(keys).toEqual(['const KEY = "heimdall.boot"', 'const KEY = "heimdall.sound"', 'const KEY = "heimdall.theme"']);
    const settings = new Set(source.flatMap(([, text]) => text.match(/VITE_\w+/g) ?? []));
    expect([...settings].sort()).toEqual(["VITE_API_URL", "VITE_DEMO_ACCOUNTS", "VITE_DEMO_EMAIL", "VITE_DEMO_PASSWORD"]);
  });

  it("has no inline script, and a policy that allows none", () => {
    // The one exception is data for search engines. Its type makes a browser skip it, so it cannot run.
    const page = readFileSync("index.html", "utf8").replace(/<script type="application\/ld\+json">[^<]*<\/script>/, "");
    expect(page).not.toMatch(/<script(?![^>]*\bsrc=)|\son\w+=|javascript:|ld\+json/);
    const policy = contentSecurityPolicy("https://api.example.com/base");
    expect(policy).toContain("default-src 'none'; script-src 'self'; style-src 'self';");
    expect(policy).toContain("connect-src 'self' https://api.example.com;");
    expect(policy).toContain("img-src 'self' data:;"); // For profile photos. Nothing else may use data: URLs.
    expect(policy.replace("img-src 'self' data:", "")).not.toMatch(/unsafe|\*|data:|blob:/);
  });

  it("is served by Vercel with the same policy as the build, and no page of another site may frame it", () => {
    const { headers, rewrites } = JSON.parse(readFileSync("vercel.json", "utf8")) as {
      headers: { source: string; headers: { key: string; value: string }[] }[]; rewrites: { source: string; destination: string }[];
    };
    const api = /^VITE_API_URL=(.+)$/m.exec(readFileSync(".env.production.example", "utf8"))![1]!;
    const sent = Object.fromEntries(headers[0]!.headers.map(({ key, value }) => [key, value]));
    expect(headers.map(({ source }) => source)).toEqual(["/(.*)"]);
    expect(sent).toMatchObject({
      "Content-Security-Policy": `${contentSecurityPolicy(api)}; frame-ancestors 'none'`,
      "X-Content-Type-Options": "nosniff", "X-Frame-Options": "DENY", "Referrer-Policy": "no-referrer",
    });
    expect(sent["Permissions-Policy"]).toContain("camera=()");
    expect(rewrites).toEqual([{ source: "/(.*)", destination: "/index.html" }]);
  });
});

it("takes the token of an emailed link out of the address", () => {
  history.replaceState(null, "", "/reset-password#token=abc_DEF-1");
  takeLinkToken();
  expect(location.href).not.toContain("abc");
  expect(linkToken()).toBe("abc_DEF-1");
});
