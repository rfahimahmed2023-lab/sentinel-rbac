import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema/index.js";
import type { department, workspaceTier } from "./schema/index.js";

export type Database = ReturnType<typeof drizzle<typeof schema, pg.Pool>>;
export type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];

/** Connects as the app role. Refuses a login that row security would not apply to. */
export async function connect(connectionString: string): Promise<{ db: Database; close: () => Promise<void> }> {
  const pool = new pg.Pool({ connectionString });
  // Without a listener, a dropped idle connection would crash the process.
  pool.on("error", (error) => console.error("Idle database connection failed:", error.message));
  try {
    const { rows } = await pool.query<{ unsafe: boolean }>(`
      select r.rolsuper or r.rolbypassrls
        or exists (select 1 from pg_class c
                   where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p')
                     and pg_has_role(current_user, c.relowner, 'member')) as unsafe
      from pg_roles r where r.rolname = current_user`);
    if (rows[0]?.unsafe !== false) {
      throw new Error("DATABASE_URL uses a role that bypasses row security. Connect as sentinel_app.");
    }
  } catch (error) {
    await pool.end();
    throw error;
  }
  return { db: drizzle(pool, { schema }), close: () => pool.end() };
}

export interface RequestContext {
  /** The company taken from the request path, after the membership check. */
  organizationId?: string;
  /** The signed-in user. */
  userId?: string;
  /** Where the user stands in the workspace, from their live membership. Only the v2 tables look at these two. */
  department?: (typeof department.enumValues)[number];
  workspaceTier?: (typeof workspaceTier.enumValues)[number];
}

/**
 * Runs work in a transaction limited to one company and user. Company tables return no rows
 * outside this. The settings end with the transaction, so pooled connections never leak them.
 */
export function withContext<T>(
  db: Database,
  context: RequestContext,
  work: (tx: Transaction) => Promise<T>,
): Promise<T> {
  return db.transaction(async (tx) => {
    await setContext(tx, context);
    return work(tx);
  });
}

/** Changes the whole context for the rest of a transaction: what is left out is cleared. Prefer withContext(). */
export async function setContext(tx: Transaction, context: RequestContext): Promise<void> {
  await tx.execute(sql`select
    set_config('app.organization_id', ${context.organizationId ?? ""}, true),
    set_config('app.user_id', ${context.userId ?? ""}, true),
    set_config('app.department', ${context.department ?? ""}, true),
    set_config('app.workspace_tier', ${context.workspaceTier ?? ""}, true)`);
}
