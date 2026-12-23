import { and, eq, sql, type SQL } from "drizzle-orm";
import type { Database, Transaction } from "../db/client.js";
import { loginAttempts, rateLimits } from "../db/schema/index.js";
import type { AccessClaims } from "./access-token.js";
import { tooManyAttempts } from "./errors.js";

/** The fifth failure in a row locks the account for a minute. Each further one doubles it, up to 15 minutes. */
const FREE_FAILURES = 4;
const FIRST_LOCK_SECONDS = 60;
const LONGEST_LOCK_SECONDS = 15 * 60;
/** Catches one address trying many accounts. High enough for an office behind one address. */
const MAX_IP_FAILURES = 50;
const IP_WINDOW_SECONDS = 15 * 60;

export const lockSeconds = (failures: number): number =>
  failures <= FREE_FAILURES
    ? 0
    : Math.min(FIRST_LOCK_SECONDS * 2 ** (failures - FREE_FAILURES - 1), LONGEST_LOCK_SECONDS);

/** One IPv6 customer controls a whole /64, so those addresses count as one. */
export const ipNetwork = (ip: string) =>
  sql`network(set_masklen(${ip}::inet, case family(${ip}::inet) when 6 then 64 else 32 end))::inet`;

/** Failures in a row for one email, known or not. A success or a password reset clears them. */
async function accountFailures(tx: Transaction, email: string) {
  const { rows } = await tx.execute<{ failures: number; seconds_since_last: number }>(sql`
    select count(*)::int as failures,
           coalesce(extract(epoch from clock_timestamp() - max(created_at)), 0)::float8 as seconds_since_last
    from login_attempts
    where email = ${email} and not succeeded
      and created_at > now() - interval '24 hours'
      and created_at > coalesce((select max(created_at) from login_attempts where email = ${email} and succeeded), '-infinity')
      and created_at > coalesce((select password_changed_at from users where email = ${email}), '-infinity')`);
  return rows[0]!;
}

/**
 * Reserves a sign-in attempt or throws 429. The attempt is saved as failed before the password is
 * checked, so a burst of parallel guesses cannot slip past the count. Blocked attempts are not
 * saved, or an attacker could keep an account locked for ever.
 */
export function beginAttempt(
  db: Database,
  attempt: { email: string; ip: string; userAgent: string | null },
  /** Everyone knows the password of a demo account. Locking it would only let one visitor shut out all the others. */
  { neverLock = false } = {},
): Promise<{ attemptId: string; locksFor: number }> {
  return db.transaction(async (tx) => {
    // One at a time per address, then per email. Always in this order, so two requests cannot deadlock.
    await tx.execute(sql`select pg_advisory_xact_lock(1, hashtext(${ipNetwork(attempt.ip)}::text))`);
    await tx.execute(sql`select pg_advisory_xact_lock(2, hashtext(${attempt.email}))`);

    const { rows } = await tx.execute<{ failures: number; retry_after: number }>(sql`
      select count(*)::int as failures,
             ceil(${IP_WINDOW_SECONDS} - extract(epoch from now() - min(created_at)))::int as retry_after
      from login_attempts
      where not succeeded and ip <<= ${ipNetwork(attempt.ip)}
        and created_at > now() - make_interval(secs => ${IP_WINDOW_SECONDS})`);
    if (rows[0]!.failures >= MAX_IP_FAILURES) throw tooManyAttempts(Math.max(1, rows[0]!.retry_after));

    const account = neverLock ? { failures: 0, seconds_since_last: 0 } : await accountFailures(tx, attempt.email);
    const wait = lockSeconds(account.failures) - account.seconds_since_last;
    if (wait > 0) throw tooManyAttempts(Math.ceil(wait));

    const [saved] = await tx
      .insert(loginAttempts)
      .values({ ...attempt, succeeded: false, failureReason: "unfinished" })
      .returning({ id: loginAttempts.id });
    return { attemptId: saved!.id, locksFor: neverLock ? 0 : lockSeconds(account.failures + 1) };
  });
}

/** Records how a reserved attempt ended. A null reason means the sign-in succeeded. */
export async function finishAttempt(tx: Transaction, attemptId: string, failureReason: string | null): Promise<void> {
  await tx
    .update(loginAttempts)
    .set({ succeeded: failureReason === null, failureReason })
    .where(eq(loginAttempts.id, attemptId));
}

/**
 * Releases an unfinished attempt when an unexpected server error aborts sign-in, so a transient
 * server failure never counts toward the user's brute-force lockout.
 */
export async function cancelAttempt(db: Database, attemptId: string): Promise<void> {
  await db
    .delete(loginAttempts)
    .where(and(eq(loginAttempts.id, attemptId), eq(loginAttempts.failureReason, "unfinished")));
}

/** Allows `limit` calls per window for a key, across all app instances. Throws 429 beyond that. */
export async function limitRate(db: Database, key: string | SQL<string>, limit: number, windowSeconds: number): Promise<void> {
  const next = sql`now() + make_interval(secs => ${windowSeconds})`;
  const expired = sql`${rateLimits.resetsAt} <= now()`;
  const [row] = await db
    .insert(rateLimits)
    .values({ key, count: 1, resetsAt: next })
    .onConflictDoUpdate({
      target: rateLimits.key,
      set: {
        count: sql`case when ${expired} then 1 else ${rateLimits.count} + 1 end`,
        resetsAt: sql`case when ${expired} then ${next} else ${rateLimits.resetsAt} end`,
      },
    })
    .returning({ count: rateLimits.count, resetsAt: rateLimits.resetsAt });
  if (row!.count > limit) {
    throw tooManyAttempts(Math.max(1, Math.ceil((row!.resetsAt.getTime() - Date.now()) / 1000)));
  }
}

export const limitRateByIp = (db: Database, action: string, ip: string, limit: number, windowSeconds: number) =>
  limitRate(db, sql<string>`${action}::text || ':' || ${ipNetwork(ip)}::text`, limit, windowSeconds);

/** Counts for each person. Behind a demo account are many people, so there it counts for each address. */
export const limitRateByPerson = (
  db: Database, action: string, { userId, visitorIp }: AccessClaims, limit: number, windowSeconds: number,
) => visitorIp ? limitRateByIp(db, `${action}:${userId}`, visitorIp, limit, windowSeconds)
  : limitRate(db, `${action}:${userId}`, limit, windowSeconds);
