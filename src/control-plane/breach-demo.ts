/**
 * The breach sandbox on the public start page. Anyone may call it, so it knows no company and no person: the attackers are
 * made up here, the answers come from the real decision point and the real chain hash, and nothing is ever written.
 */
import { isIPv6 } from "node:net";
import { sql } from "drizzle-orm";
import type { Context } from "hono";
import { z } from "zod";
import { tooManyAttempts } from "../auth/errors.js";
import type { Database } from "../db/client.js";
import type { AppEnv } from "../http/app.js";
import { body } from "../http/input.js";
import { evaluate, type LiveMembership, type PolicyInput, type PolicyResult } from "./pdp.js";
import { microsecondsSince, refusalFor } from "./pep-proxy.js";

const WINDOW_MS = 60_000;
const PER_ADDRESS = 20;
const IN_ALL = 600;

export interface ChainDiff {
  sequence: number;
  action: string;
  tamperedField: string;
  originalValue: string;
  tamperedValue: string;
  /** What the chain recorded, and what the changed row hashes to. */
  expectedHash: string;
  actualHash: string;
  /** The next event still names the hash of the original. */
  nextEventPreviousHash: string;
}

const person = (changes: Partial<LiveMembership>): LiveMembership => ({
  id: "attacker", status: "active", offboardedAt: null, tokenVersion: 1, department: "hr", workspaceTier: "dept_admin", ...changes,
});
/** Each has everything an attacker could wish for, except the one thing that the rule looks at. */
const attack = (input: Partial<PolicyInput> & Pick<PolicyInput, "membership" | "action">): PolicyInput => ({
  actor: { userId: "attacker", tokenVersion: 1 }, liveSessionValid: true, targetDepartment: "finance", activeJitGrant: false, hasRecentStepUp: true, ...input,
});
const ATTACKS = {
  offboard_jwt_replay: attack({
    membership: person({ department: "finance", status: "suspended", offboardedAt: new Date(0), tokenVersion: 2 }), action: "records.read",
  }),
  hr_read_finance: attack({ membership: person({}), action: "records.read" }),
  jit_self_approve: attack({ membership: person({ department: "finance" }), action: "jit.decide", requesterMembershipId: "attacker" }),
};
const TAMPERED: PolicyResult = {
  decision: "DENY", ruleId: "audit.chain_broken", severity: "critical",
  reason: "The changed row no longer gives the hash that the chain recorded for it, and the next event still names the original.",
};
const schema = z.strictObject({ scenario: z.enum(["offboard_jwt_replay", "hr_read_finance", "jit_self_approve", "audit_row_tamper"]) });

export function createBreachDemo(db: Database) {
  // shortcut: counts in memory, because this may not write, so each server has its own limit. Use a shared cache if there are many.
  const calls = new Map<string, number>();
  let total = 0;
  let resetsAt = 0;
  function limit(ip: string) {
    const now = Date.now();
    if (now >= resetsAt) { calls.clear(); total = 0; resetsAt = now + WINDOW_MS; }
    // One IPv6 customer controls a whole /64.
    const network = isIPv6(ip) ? ip.split("::")[0]!.split(":").slice(0, 4).join(":") : ip;
    const own = (calls.get(network) ?? 0) + 1;
    if (own > PER_ADDRESS || total >= IN_ALL) throw tooManyAttempts(Math.ceil((resetsAt - now) / 1000));
    calls.set(network, own);
    total++;
  }

  return async (c: Context<AppEnv>) => {
    limit(c.var.info.ip);
    const { scenario } = await body(c, schema);
    const start = performance.now();
    if (scenario === "audit_row_tamper") {
      const { rows } = await db.execute<{ diff: ChainDiff }>(sql`select app.demonstrate_tampering() as diff`);
      const { diff } = rows[0]!;
      if (diff.expectedHash === diff.actualHash) throw new Error("The audit chain hash does not notice a changed row.");
      return c.json({ scenario, ...TAMPERED, latencyUs: microsecondsSince(start), httpStatus: 409, chainDiff: diff });
    }
    const result = evaluate(ATTACKS[scenario]);
    return c.json({ scenario, ...result, latencyUs: microsecondsSince(start), httpStatus: refusalFor(result).status });
  };
}
