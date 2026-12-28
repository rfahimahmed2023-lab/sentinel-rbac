/** A company whose people stand in different departments and tiers, for the v2 tests. */
import { verifyAuditChain } from "../src/db/audit.js";
import { type RequestContext, withContext } from "../src/db/client.js";
import { type department, departmentRecords, type workspaceTier } from "../src/db/schema/index.js";
import { type Browser, join, signUp } from "./auth-helpers.js";
import { db, owner } from "./helpers.js";

export type Department = (typeof department.enumValues)[number];
export type Tier = (typeof workspaceTier.enumValues)[number];
export const SILOS = ["hr", "finance", "it"] as const;
export const records = (of: string) => `/api/v2/departments/${of}/records`;

export async function place(membershipId: string, department: Department, tier: Tier) {
  await owner.query("update memberships set department = $2, workspace_tier = $3 where id = $1", [membershipId, department, tier]);
}
export interface Person { browser: Browser; email: string; userId: string; membershipId: string; department: Department; tier: Tier }

/** A company with one record in each silo. `people` join as plain members of the v1 console, which grants nothing here. */
export async function workforce<Name extends string>(people: Record<Name, [Department, Tier]>) {
  const boss = await signUp();
  await boss.browser.stepUp();
  const { rows } = await owner.query("select id from memberships where organization_id = $1", [boss.organizationId]);
  const joined: Record<string, Person> = {
    boss: { ...boss, membershipId: rows[0].id, department: "executive", tier: "leadership" },
  };
  for (const [name, [department, tier]] of Object.entries(people) as [Name, [Department, Tier]][]) {
    const person = await join(boss.browser, "member");
    await place(person.membershipId, department, tier);
    joined[name] = { ...person, department, tier };
  }
  for (const silo of SILOS) {
    await owner.query("insert into department_records (organization_id, department, title) values ($1, $2, $3)",
      [boss.organizationId, silo, `${silo} secret`]);
  }
  return { id: boss.organizationId, ...(joined as Record<Name | "boss", Person>) };
}

/** What the enforcement point tells PostgreSQL about a person. */
export const as = (organizationId: string, person: Person): RequestContext =>
  ({ organizationId, userId: person.userId, department: person.department, workspaceTier: person.tier });
export const visibleSilos = async (context: RequestContext) =>
  (await withContext(db, context, (tx) => tx.select({ department: departmentRecords.department }).from(departmentRecords)))
    .map((row) => row.department).sort();

export const ledger = async (organizationId: string, userId?: string) => (await owner.query(
  `select * from policy_decisions where organization_id = $1 and ($2::uuid is null or actor_user_id = $2) order by created_at`,
  [organizationId, userId ?? null])).rows;
export const incidents = async (organizationId: string) => (await owner.query(
  `select i.*, d.rule_id, e.hash as event_hash, e.action from security_incidents i
   join policy_decisions d on d.id = i.policy_decision_id join audit_events e on e.id = i.audit_event_id
   where i.organization_id = $1 order by i.created_at`, [organizationId])).rows;
export const chainOf = (organizationId: string) => withContext(db, { organizationId }, verifyAuditChain);
