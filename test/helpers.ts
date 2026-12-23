import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import pg from "pg";
import { connect, withContext } from "../src/db/client.js";
import { membershipRoles, memberships, organizations, roles, users } from "../src/db/schema/index.js";

export const { db, close } = await connect(process.env.TEST_APP_URL!);
export const owner = new pg.Pool({ connectionString: process.env.TEST_OWNER_URL! });
export const closeAll = async () => { await close(); await owner.end(); };

/** The PostgreSQL error code, which Drizzle wraps in `cause`. */
export async function errorCode(promise: Promise<unknown>): Promise<string | undefined> {
  try { await promise; } catch (error) { return ((error as Error).cause as pg.DatabaseError)?.code; }
  return undefined;
}
export const RLS_OR_PRIVILEGE = "42501";
export const FOREIGN_KEY = "23503";
export const UNIQUE = "23505";
export const CHECK = "23514";

export async function createUser(): Promise<string> {
  const [user] = await db.insert(users)
    .values({ email: `${randomUUID()}@example.com`, name: "Test", passwordHash: "$argon2id$test" })
    .returning({ id: users.id });
  return user!.id;
}

/** Registers a company the way the app will: entirely as the restricted app role. */
export async function createCompany(userId?: string) {
  const ownerId = userId ?? (await createUser());
  const organizationId = randomUUID();
  return withContext(db, { organizationId, userId: ownerId }, async (tx) => {
    await tx.insert(organizations).values({ id: organizationId, name: "Acme", slug: `acme-${organizationId}` });
    const [membership] = await tx.insert(memberships).values({ organizationId, userId: ownerId }).returning();
    const [role] = await tx.select().from(roles)
      .where(and(eq(roles.organizationId, organizationId), eq(roles.systemRole, "owner")));
    await tx.insert(membershipRoles).values({ organizationId, membershipId: membership!.id, roleId: role!.id });
    return { organizationId, userId: ownerId, membershipId: membership!.id, ownerRoleId: role!.id };
  });
}
