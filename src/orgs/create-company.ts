import { randomBytes, randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { setContext, type Transaction } from "../db/client.js";
import { membershipRoles, memberships, organizations, roles } from "../db/schema/index.js";

/** Creates a company with its system roles and makes the user its Owner. Changes the context. */
export async function createCompany(tx: Transaction, userId: string, name: string) {
  const organizationId = randomUUID();
  await setContext(tx, { organizationId, userId });
  const [company] = await tx.insert(organizations).values({ id: organizationId, name, slug: slugFor(name) })
    .returning({ id: organizations.id, name: organizations.name, slug: organizations.slug });
  const [membership] = await tx.insert(memberships).values({ organizationId, userId }).returning();
  const [owner] = await tx.select({ id: roles.id }).from(roles)
    .where(and(eq(roles.organizationId, organizationId), eq(roles.systemRole, "owner")));
  await tx.insert(membershipRoles)
    .values({ organizationId, membershipId: membership!.id, roleId: owner!.id, grantedBy: userId });
  return company!;
}

function slugFor(name: string): string {
  const base = name.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  return `${base.replace(/-+$/, "") || "company"}-${randomBytes(4).toString("hex")}`;
}
