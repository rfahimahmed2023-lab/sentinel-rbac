import { type SQL, sql } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";

export interface PersonRef { membershipId: string; name: string }

/** The person behind a membership column, for an answer. Null once they were removed. */
export const person = (membershipId: PgColumn): SQL<PersonRef | null> => sql`(
  select json_build_object('membershipId', m.id, 'name', coalesce(m.name, u.name)) from memberships m join users u on u.id = m.user_id
  where m.organization_id = app.current_organization_id() and m.id = ${membershipId})`;
