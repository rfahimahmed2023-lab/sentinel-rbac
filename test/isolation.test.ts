import { randomBytes, randomUUID } from "node:crypto";
import { eq, getTableName, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect, withContext } from "../src/db/client.js";
import { PERMISSIONS } from "../src/db/permissions.js";
import {
  auditEvents, invitations, membershipRoles, memberships, organizations, permissions, rolePermissions, roles,
} from "../src/db/schema/index.js";
import { CHECK, closeAll, createCompany, createUser, db, errorCode, FOREIGN_KEY, owner, RLS_OR_PRIVILEGE } from "./helpers.js";

let a: Awaited<ReturnType<typeof createCompany>>;
let b: Awaited<ReturnType<typeof createCompany>>;
const tokenHash = randomBytes(32);

beforeAll(async () => {
  a = await createCompany();
  b = await createCompany();
  await withContext(db, b, (tx) => tx.insert(invitations).values({
    organizationId: b.organizationId, email: "new@example.com", roleId: b.ownerRoleId,
    tokenHash, expiresAt: new Date(Date.now() + 1000),
  }));
  for (const company of [a, b]) {
    await withContext(db, company, (tx) => tx.insert(auditEvents).values({
      organizationId: company.organizationId, actorType: "system", action: "org.created", outcome: "success",
    }));
  }
});
afterAll(closeAll);

const tenantTables = { memberships, roles, rolePermissions, membershipRoles, invitations, auditEvents };
/** The v2 tables. What they show depends on the department as well, so control-plane-v2.test.ts tries them. */
const ecosystemTables = [
  "approval_requests", "department_records", "desk_sessions", "jit_access_requests", "policy_decisions", "policy_exceptions", "security_incidents", "work_items",
];
/** Belongs to a person, like a session: it only notes which company they were in. Every query names the user. */
const personal = ["biometric_challenges"];

describe("company isolation", () => {
  it("covers every table that has organization_id", async () => {
    const { rows } = await owner.query(`
      select c.relname, c.relrowsecurity,
        exists (select 1 from pg_index i where i.indrelid = c.oid and i.indnkeyatts > 1
                and i.indkey[0] = a.attnum) as composite_index
      from pg_class c join pg_attribute a on a.attrelid = c.oid and a.attname = 'organization_id'
      where c.relkind = 'r' and c.relnamespace = 'public'::regnamespace order by 1`);
    const tenant = rows.filter((row) => !personal.includes(row.relname));
    expect(tenant.map((row) => row.relname)).toEqual([...Object.values(tenantTables).map((table) => getTableName(table)), ...ecosystemTables].sort());
    for (const row of tenant) expect(row).toMatchObject({ relrowsecurity: true, composite_index: true });
  });

  it.each(Object.entries(tenantTables))("%s: unfiltered queries return only the selected company", async (_, table) => {
    const seenByB = await withContext(db, b, (tx) => tx.select({ org: table.organizationId }).from(table));
    expect(seenByB.length).toBeGreaterThan(0);
    expect(new Set(seenByB.map((r) => r.org))).toEqual(new Set([b.organizationId]));
    expect(await db.select({ org: table.organizationId }).from(table)).toEqual([]);
  });

  it("cannot read, change or write another company's rows even when asking for them", async () => {
    await withContext(db, a, async (tx) => {
      expect(await tx.select().from(organizations).where(eq(organizations.id, b.organizationId))).toEqual([]);
      const changed = await tx.update(memberships).set({ status: "suspended" })
        .where(eq(memberships.id, b.membershipId)).returning();
      expect(changed).toEqual([]);
      expect((await tx.delete(memberships).where(eq(memberships.id, b.membershipId)).returning())).toEqual([]);
    });
    expect(await errorCode(withContext(db, a, (tx) =>
      tx.insert(memberships).values({ organizationId: b.organizationId, userId: a.userId })))).toBe(RLS_OR_PRIVILEGE);
    expect(await errorCode(withContext(db, a, (tx) =>
      tx.update(memberships).set({ organizationId: b.organizationId })))).toBe(RLS_OR_PRIVILEGE);
  });

  it("rejects a role from another company even for the table owner", async () => {
    await expect(owner.query(
      "insert into membership_roles (organization_id, membership_id, role_id) values ($1, $2, $3)",
      [a.organizationId, a.membershipId, b.ownerRoleId],
    )).rejects.toMatchObject({ code: FOREIGN_KEY });
  });

  it("does not leak context to the next query on a pooled connection", async () => {
    await withContext(db, a, (tx) => tx.select().from(roles));
    for (let i = 0; i < 20; i++) expect(await db.select().from(roles)).toEqual([]);
  });

  it("lists a user's own companies only while none is selected", async () => {
    const second = await createCompany(a.userId);
    const mine = await withContext(db, { userId: a.userId }, (tx) => tx.select().from(organizations));
    expect(new Set(mine.map((o) => o.id))).toEqual(new Set([a.organizationId, second.organizationId]));
    const inside = await withContext(db, a, (tx) => tx.select().from(memberships));
    expect(inside.map((m) => m.organizationId)).toEqual([a.organizationId]);
  });

  it("finds the company for an invite link and nothing for a wrong one", async () => {
    const find = async (hash: Buffer) =>
      (await db.execute<{ id: string | null }>(sql`select app.invitation_organization_id(${hash}) as id`)).rows[0]!.id;
    expect(await find(tokenHash)).toBe(b.organizationId);
    expect(await find(randomBytes(32))).toBeNull();
  });

  it("refuses to start as a role that bypasses row security", async () => {
    await expect(connect(process.env.TEST_OWNER_URL!)).rejects.toThrow(/bypasses row security/);
  });
});

describe("roles", () => {
  it("gives a new company the four system roles with the agreed permissions", async () => {
    const rows = await withContext(db, a, (tx) => tx.select().from(rolePermissions)
      .innerJoin(roles, eq(roles.id, rolePermissions.roleId)));
    const granted = (name: string) =>
      rows.filter((r) => r.roles.systemRole === name).map((r) => r.role_permissions.permissionKey).sort();
    expect(granted("owner")).toEqual([...PERMISSIONS].sort());
    expect(granted("admin")).toEqual(PERMISSIONS.filter((p) => p !== "org.manage").sort());
    expect(granted("auditor")).toEqual(["audit.export", "audit.read", "members.read", "org.read", "roles.read"]);
    expect(granted("member")).toEqual(["members.read", "org.read"]);
  });

  it("keeps the TypeScript permission list equal to the database", async () => {
    const rows = await db.select({ key: permissions.key }).from(permissions);
    expect(rows.map((r) => r.key).sort()).toEqual([...PERMISSIONS].sort());
  });

  it("lets the app edit custom roles but not system roles", async () => {
    await withContext(db, a, async (tx) => {
      const [custom] = await tx.insert(roles).values({ organizationId: a.organizationId, name: "Support" }).returning();
      await tx.insert(rolePermissions)
        .values({ organizationId: a.organizationId, roleId: custom!.id, permissionKey: "members.read" });
      expect(await tx.delete(roles).where(eq(roles.id, custom!.id)).returning()).toHaveLength(1);

      const ownerRole = eq(roles.id, a.ownerRoleId);
      expect(await tx.update(roles).set({ name: "Renamed" }).where(ownerRole).returning()).toEqual([]);
      expect(await tx.delete(roles).where(ownerRole).returning()).toEqual([]);
      expect(await tx.delete(rolePermissions).where(eq(rolePermissions.roleId, a.ownerRoleId)).returning()).toEqual([]);
    });
    const memberRole = (await withContext(db, a, (tx) =>
      tx.select().from(roles).where(eq(roles.systemRole, "member"))))[0]!;
    expect(await errorCode(withContext(db, a, (tx) => tx.insert(rolePermissions)
      .values({ organizationId: a.organizationId, roleId: memberRole.id, permissionKey: "org.manage" }))))
      .toBe(RLS_OR_PRIVILEGE);
  });

  it("rejects a password that is not an Argon2id hash", async () => {
    const id = await createUser();
    expect(await errorCode(db.execute(sql`update users set password_hash = 'hunter2' where id = ${id}`))).toBe(CHECK);
  });
});

it("has no context by default", async () => {
  expect(await errorCode(db.insert(organizations).values({ id: randomUUID(), name: "x", slug: "x" }))).toBe(RLS_OR_PRIVILEGE);
});
