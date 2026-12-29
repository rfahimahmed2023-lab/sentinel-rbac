/**
 * Do the security tests bite? Breaks one security check at a time, runs the tests that should notice, and restores the
 * file. Exits with 1 if any break goes unnoticed. Needs the same database as `npm test`. Run it on a clean work tree.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const PDP = "src/control-plane/pdp.ts";
const ECOSYSTEM = "drizzle/0011_ecosystem_v2.sql";
const V2 = ["control-plane-v2"];

/** What is broken, in which file, the exact code, what replaces it, and the test files that should fail. */
const BREAKS = [
  ["Policy engine stops comparing token_version", PDP,
    "if (actor.tokenVersion !== membership.tokenVersion) return", "if (false) return", V2],
  ["v1 guard stops comparing token_version", "src/auth/service.ts",
    "membership.offboardedAt || membership.tokenVersion !== claims.tokenVersion", "membership.offboardedAt", V2],
  ["Offboarding no longer raises token_version", "src/control-plane/offboard.ts",
    "tokenVersion: sql`${memberships.tokenVersion} + 1`", "tokenVersion: sql`${memberships.tokenVersion}`", V2],
  ["Policy engine lets any department read any other", PDP,
    "if (own) return allow(\"department.own\", \"Their own department.\");\n      if (input.activeJitGrant) return allow",
    "if (own || targetDepartment) return allow(\"department.own\", \"Their own department.\");\n      if (input.activeJitGrant) return allow", V2],
  ["Row security drops the department condition", ECOSYSTEM,
    "(\"department_records\".\"department\" = (select app.current_department()) or (select app.current_workspace_tier()) = 'leadership'\n",
    "(true or (select app.current_workspace_tier()) = 'leadership'\n", V2],
  ["Row security shows audit events of every company", "drizzle/0001_schema.sql",
    "CREATE POLICY \"audit_events_select\" ON \"audit_events\" AS PERMISSIVE FOR SELECT TO \"sentinel_app\" USING (\"audit_events\".\"organization_id\" = (select app.current_organization_id()))",
    "CREATE POLICY \"audit_events_select\" ON \"audit_events\" AS PERMISSIVE FOR SELECT TO \"sentinel_app\" USING (true)", ["isolation", "audit"]],
  ["Policy engine allows self-approval", PDP,
    "if (input.requesterMembershipId === membership.id) return", "if (false) return", V2],
  ["Database allows self-approved just-in-time access", ECOSYSTEM,
    "CHECK (\"jit_access_requests\".\"requester_membership_id\" <> \"jit_access_requests\".\"approver_membership_id\")", "CHECK (true)", V2],
  ["No second look at the person after the decision", "src/control-plane/pep-proxy.ts",
    "if (membership?.status !== \"active\" || membership.offboardedAt || membership.tokenVersion !== tokenVersion) throw notSignedIn();",
    "if (!membership) throw notSignedIn();", V2],
  ["Reused refresh token no longer ends the session", "src/auth/sessions.ts",
    "await revokeSession(tx, id, \"refresh_token_reuse\");", "", ["sessions", "attacks"]],
  ["Passkey clone detection is off", "src/auth/webauthn.ts",
    "if ((input.previousSignCount > 0 || signCount > 0) && signCount <= input.previousSignCount)", "if (false)", ["biometric-attacks"]],
  ["Passkeys work without user verification", "src/auth/webauthn.ts",
    "if (!userPresent || !userVerified)", "if (!userPresent)", ["biometric-attacks"]],
];

function failingTests(files) {
  const folder = mkdtempSync(join(tmpdir(), "sabotage-"));
  const outputFile = join(folder, "report.json");
  spawnSync("npx", ["vitest", "run", "--reporter=json", `--outputFile=${outputFile}`, ...files.map((name) => `test/${name}.test.ts`)],
    { stdio: "ignore" });
  const report = JSON.parse(readFileSync(outputFile, "utf8"));
  rmSync(folder, { recursive: true });
  // A break that stops a file from loading proves nothing about its tests.
  if (report.numTotalTests === 0) throw new Error("No tests ran. Is the database up?");
  return report.numFailedTests;
}

const everyFile = [...new Set(BREAKS.flatMap(([, , , , files]) => files))];
if (failingTests(everyFile) > 0) throw new Error("The tests must pass before anything is broken.");

let missed = 0;
console.log("| Security check removed | Tests that failed |\n| --- | --- |");
for (const [name, file, code, broken, files] of BREAKS) {
  const original = readFileSync(file, "utf8");
  if (original.split(code).length !== 2) throw new Error(`Expected this exactly once in ${file}: ${code}`);
  let failed;
  try {
    writeFileSync(file, original.replace(code, () => broken));
    failed = failingTests(files);
  } finally {
    writeFileSync(file, original);
  }
  if (failed === 0) missed++;
  console.log(`| ${name} | ${failed || "**none: not caught**"} |`);
}
console.log(`\n${BREAKS.length - missed} of ${BREAKS.length} caught.`);
process.exitCode = missed ? 1 : 0;
