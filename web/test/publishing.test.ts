import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import packageJson from "../package.json";
import { HOME_TITLE } from "../src/lib/hooks";

/** What search engines and link previews read. They see the files as they are, before any script has run. */
const SITE = "https://heimdall.fahimrafi.dev/";
const page = new DOMParser().parseFromString(readFileSync("index.html", "utf8"), "text/html");
const meta = (name: string) => page.querySelector(`meta[name="${name}"], meta[property="${name}"]`)?.getAttribute("content");
const file = (url: string) => `public/${url.replace(SITE, "").replace(/^\//, "")}`;

/** The size that a PNG or JPEG states about itself. */
function sizeOf(path: string): [number, number] {
  const bytes = readFileSync(path);
  if (bytes.readUInt32BE(0) === 0x89504e47) return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
  for (let at = 2; at < bytes.length; at += 2 + bytes.readUInt16BE(at + 2)) {
    if ([0xc0, 0xc1, 0xc2].includes(bytes[at + 1]!)) return [bytes.readUInt16BE(at + 7), bytes.readUInt16BE(at + 5)];
  }
  throw new Error(`${path} has no size`);
}

describe("the published page", () => {
  it("may be found, under one address, in every file that names it", () => {
    expect(meta("robots")).toBeUndefined();
    expect(page.querySelector("link[rel=canonical]")?.getAttribute("href")).toBe(SITE);
    expect(meta("og:url")).toBe(SITE);
    const robots = readFileSync("public/robots.txt", "utf8");
    expect(robots).toMatch(/^User-agent: \*\nAllow: \/$/m);
    expect(robots).not.toMatch(/^Disallow: ./m);
    expect(robots).toContain(`Sitemap: ${SITE}sitemap.xml`);
    const map = new DOMParser().parseFromString(readFileSync("public/sitemap.xml", "utf8"), "application/xml");
    expect(map.querySelector("parsererror")).toBeNull();
    // Every other address answers with the same page and the same canonical link, so only one belongs in the map.
    expect([...map.querySelectorAll("loc")].map((loc) => loc.textContent)).toEqual([SITE]);
  });

  it("has a title and a description that fit a search result, and the app keeps the title", () => {
    expect(page.title).toBe(HOME_TITLE);
    expect(page.title.length).toBeLessThanOrEqual(70);
    expect(meta("description")!.length).toBeGreaterThan(70);
    expect(meta("description")!.length).toBeLessThanOrEqual(160);
  });

  it("has a complete link preview with a picture that exists", () => {
    for (const name of ["title", "description", "image", "image:alt"]) expect([name, meta(`twitter:${name}`)]).toEqual([name, meta(`og:${name}`)]);
    expect(meta("twitter:card")).toBe("summary_large_image");
    expect(sizeOf(file(meta("og:image")!))).toEqual([Number(meta("og:image:width")), Number(meta("og:image:height"))]);
    expect(readFileSync(file(meta("og:image")!)).length).toBeLessThan(300_000); // Some messengers skip larger pictures.
  });

  it("has icons that exist, one of them at the size that search results use", () => {
    const icons = [...page.querySelectorAll("link[rel=icon]")].map((link) => link.getAttribute("href")!);
    expect(icons).toEqual(["/favicon.ico", "/favicon-96.png", "/favicon.svg"]);
    for (const icon of icons) expect(existsSync(file(icon))).toBe(true);
    expect(sizeOf(file("/favicon-96.png"))).toEqual([96, 96]);
    expect(sizeOf(file("/heimdall-logo.png"))).toEqual([128, 128]);
    expect(readFileSync(file("/favicon.ico")).readUInt32BE(0)).toBe(0x00000100);
    expect(readdirSync("public").sort()).toEqual(["favicon-96.png", "favicon.ico", "favicon.svg", "heimdall-logo.png", "og-card.jpg", "robots.txt", "sitemap.xml", "theme.js"]);
  });

  it("describes the software for machines, and claims no ratings that nobody gave", () => {
    const [data, ...more] = [...page.querySelectorAll("script[type='application/ld+json']")].map((script) => JSON.parse(script.textContent!) as Record<string, unknown>);
    expect(more).toEqual([]);
    expect(data).toMatchObject({ "@context": "https://schema.org", "@type": "SoftwareApplication", name: "Heimdall", url: SITE, image: meta("og:image"), author: { "@type": "Person", name: "Fahim Ahmed Rafi", url: "https://fahimrafi.dev/" } });
    expect(JSON.stringify(data)).not.toMatch(/"(aggregateRating|ratingValue|review)"/i);
  });

  it("says what it is without JavaScript", () => {
    const text = /<noscript>([\s\S]+)<\/noscript>/.exec(readFileSync("index.html", "utf8"))![1]!;
    for (const words of ["<h1>", "role-based access control", "audit log", "Fahim Ahmed Rafi", "needs JavaScript"]) expect(text).toContain(words);
    expect(text).not.toMatch(/<(script|style|img|iframe)|style=/);
  });
});

/** Vercel gets this folder and nothing around it. The tests compare with the API next door, so the build must leave them out. */
it("builds without a file from outside this folder", () => {
  expect(packageJson.scripts.build).toBe("tsc -p tsconfig.build.json && vite build");
  expect(JSON.parse(readFileSync("tsconfig.build.json", "utf8")).include).toEqual(["src", "vite.config.ts"]);
  expect(JSON.parse(readFileSync("tsconfig.json", "utf8")).include).toContain("test");
  const outside = readdirSync("src", { recursive: true, encoding: "utf8" }).filter((path) => /[.]tsx?$/.test(path)
    && [...readFileSync(`src/${path}`, "utf8").matchAll(/(?:from|import)\s*\(?"([.][^"]+)"/g)].some(([, to]) => new URL(to!, `file:///web/src/${path}`).pathname.startsWith("/web/") === false));
  expect(outside).toEqual([]);
});
