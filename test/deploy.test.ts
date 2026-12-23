import { describe, expect, it } from "vitest";
import { demoAccess } from "../src/demo-access.js";
import { newPassword } from "../src/http/input.js";
import { PASSWORD_RULES } from "../web/src/lib/password-rules.js";

describe("the demo company", () => {
  const local = "postgres://app:x@localhost:5432/db";
  const remote = "postgresql://app:x@ep-1.eu.neon.tech/db?sslmode=verify-full";

  it("goes into a local development database without asking", () => {
    expect(demoAccess({ DATABASE_URL: local })).toBe("local");
    expect(demoAccess({ DATABASE_URL: local, NODE_ENV: "development", ALLOW_PUBLIC_DEMO: "true" })).toBe("local");
  });

  it.each([
    ["another machine", { DATABASE_URL: remote }], ["production", { DATABASE_URL: remote, NODE_ENV: "production" }],
    ["production on one machine", { DATABASE_URL: local, NODE_ENV: "production" }],
  ])("needs ALLOW_PUBLIC_DEMO=true, spelled exactly, for %s", (_, env) => {
    for (const ALLOW_PUBLIC_DEMO of [undefined, "", "false", "1", "yes", "TRUE", " true"]) expect(() => demoAccess({ ...env, ALLOW_PUBLIC_DEMO })).toThrow(/ALLOW_PUBLIC_DEMO=true/);
    expect(demoAccess({ ...env, ALLOW_PUBLIC_DEMO: "true" })).toBe("public");
  });
});

it("the password checklist in the browser asks for what the API asks for", () => {
  for (const password of ["", "Aa1!", "Heimdall!Demo2026", "heimdall!demo2026", "HEIMDALL!DEMO2026", "Heimdall!Demo-xyz", "Heimdall0Demo2026", "HeimdallDémo2026", "Heimdall Demo 2026", "Heimda\u0301llDemo2026", "ÄÖÜheimdall!2026"]) {
    expect([password, PASSWORD_RULES.every(({ test }) => test(password))]).toEqual([password, newPassword.safeParse(password).success]);
  }
});
