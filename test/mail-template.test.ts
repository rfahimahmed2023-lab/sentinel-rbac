import { describe, expect, it } from "vitest";
import { createOutbox, type Mail } from "../src/mail.js";
import { confirmationEmail, escapeHtml, invitationEmail, passwordResetEmail } from "../src/mail/template.js";

const link = "https://heimdall.example/page#token=abc_DEF-123";
const all = [
  ["invitation", invitationEmail("Bifrost Freight", link), "Accept Invitation", "7 days"],
  ["confirmation", confirmationEmail(link), "Confirm Email", "24 hours"],
  ["password reset", passwordResetEmail(link), "Reset Password", "5 minutes"],
] as const;
const hostile = [
  `<script>alert(1)</script>`, `"><img src=x onerror=alert(1)>`, `' onmouseover='alert(1)`, `</title></h1><a href="https://evil.example">Sign in</a>`,
  `<!--<style>*{display:none}</style>`, `A & B <b>Ltd</b>`,
];
/** What a program shows as text: without tags, and with entities turned back. */
const shown = (html: string) => html.replace(/<[^>]*>/g, "")
  .replace(/&(lt|gt|quot|#39|amp);/g, (_, name: string) => ({ lt: "<", gt: ">", quot: '"', "#39": "'", amp: "&" })[name]!);

describe("escapeHtml", () => {
  it("replaces every character that can leave text or a quoted attribute", () => {
    expect(escapeHtml(`<a href="x" title='y'>&amp;</a>`)).toBe("&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;amp;&lt;/a&gt;");
    expect(escapeHtml("Größe, 東京, plain")).toBe("Größe, 東京, plain");
  });
});

describe.each(all)("the %s email", (_, mail, action, lifetime) => {
  it("has one button and one spelled-out link, both to the page with the token after #", () => {
    const links = [...mail.html.matchAll(/<a href="([^"]*)"[^>]*>([^<]*)<\/a>/g)].map(([, href, text]) => [href, text]);
    expect(links).toEqual([[link, action], [link, link]]);
  });

  it("says the same in plain text", () => {
    expect(mail.text).toContain(link);
    for (const part of mail.text.split("\n\n")) for (const line of part.split("\n")) expect(shown(mail.html)).toContain(line.replace(/:$/, ""));
    expect(mail.text).toContain(lifetime);
    expect(mail.text).toContain("Heimdall Security · If you did not expect this email, you can safely ignore it.");
  });

  it("loads no scripts, trackers, or third-party assets — only the first-party Heimdall crest PNG", () => {
    expect(mail.html).not.toMatch(/<(script|link|iframe|svg|object|video|form)\b|url\(|@import|\son\w+=/i);
    const srcs = [...mail.html.matchAll(/\ssrc="([^"]*)"/gi)].map(([, src]) => src);
    expect(srcs).toEqual(["https://heimdall.example/heimdall-logo.png"]);
  });
});

describe("a company name", () => {
  it.each(hostile)("cannot add anything to the page: %s", (name) => {
    const { html, text, subject } = invitationEmail(name, link);
    expect(html).not.toContain(name);
    expect(html).toContain(escapeHtml(name));
    const tags = (page: string) => page.match(/<\/?[a-z!][^>]*>/gi);
    expect(tags(html)).toEqual(tags(invitationEmail("Plain", link).html));
    expect([text.includes(name), subject.includes(name)]).toEqual([true, true]); // Plain text needs no escaping.
  });
});

it("a link is escaped too", () => {
  expect(passwordResetEmail(`https://a.example/"><script>`).html).toContain(`href="https://a.example/&quot;&gt;&lt;script&gt;"`);
});

it("the outbox hands both forms to the mailer, with the token only after #", async () => {
  const sent: Mail[] = [];
  const { send, link } = createOutbox({ send: async (mail) => void sent.push(mail) }, "https://heimdall.example");
  send({ to: "ann@example.com", ...passwordResetEmail(link("reset-password", "abc")) });
  expect(sent).toHaveLength(1);
  for (const form of [sent[0]!.text, sent[0]!.html!]) {
    for (const [url] of form.matchAll(/https:\/\/[^\s"<]+/g)) expect(["https://heimdall.example/reset-password#token=abc", "https://heimdall.example/heimdall-logo.png"]).toContain(url);
  }
});
