import { sql } from "drizzle-orm";
import { customType, pgRole, timestamp, uuid } from "drizzle-orm/pg-core";

/** The role the running app connects as. Created outside migrations, see docker/init-roles.sh. */
export const appRole = pgRole("sentinel_app").existing();

export const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => "bytea",
});

export const id = () => uuid("id").primaryKey().default(sql`uuidv7()`);
export const timestamptz = (name: string) => timestamp(name, { withTimezone: true });
export const createdAt = () => timestamptz("created_at").notNull().defaultNow();
export const updatedAt = () =>
  timestamptz("updated_at").notNull().defaultNow().$onUpdate(() => new Date());

/**
 * Transaction-local context, set by withContext(). Both are NULL when unset, so a query
 * without context matches no rows. The SELECT wrapper lets PostgreSQL evaluate each once per query.
 */
export const currentOrganizationId = sql`(select app.current_organization_id())`;
export const currentUserId = sql`(select app.current_user_id())`;
