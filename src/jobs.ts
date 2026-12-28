import { sql } from "drizzle-orm";
import type { AnchorService } from "./anchor/service.js";
import { AppError } from "./auth/errors.js";
import { limitRate } from "./auth/throttle.js";
import type { Database } from "./db/client.js";

const DAY_SECONDS = 24 * 60 * 60;
const JIT_SWEEP_SECONDS = 5 * 60;

/** Deletes expired sign-in data. See app.clean_up() in drizzle/0008_hardening.sql for the times. */
export async function cleanUp(db: Database) {
  const total = { login_attempts: 0, sessions: 0, user_tokens: 0, rate_limits: 0 };
  let removed: number;
  do {
    removed = 0;
    const { rows } = await db.execute<Record<keyof typeof total, string>>(sql`select * from app.clean_up()`);
    for (const table of Object.keys(total) as (keyof typeof total)[]) {
      total[table] += Number(rows[0]![table]);
      removed += Number(rows[0]![table]);
    }
  } while (removed > 0);
  return total;
}

/**
 * Marks just-in-time grants that ran out, and logs each one. Nobody waits for this: access ends at the minute by itself.
 * See app.expire_jit_grants() in drizzle/0012_ems_soc.sql.
 */
export async function expireGrants(db: Database): Promise<number> {
  let total = 0;
  for (let expired = -1; expired !== 0; total += expired) {
    const { rows } = await db.execute<{ n: number }>(sql`select app.expire_jit_grants() as n`);
    expired = rows[0]!.n;
  }
  return total;
}

/** Runs the jobs inside the server. With several servers, one of them runs each job per interval. */
export function startJobs({ db, anchors, anchorMinutes }: { db: Database; anchors: AnchorService; anchorMinutes: number }) {
  async function run(name: string, seconds: number, work: () => Promise<unknown>) {
    try {
      // A little shorter than the interval, so an early timer does not skip a turn.
      await limitRate(db, `job:${name}`, 1, seconds * 0.9);
      console.log(`Job ${name}:`, await work());
    } catch (error) {
      if (error instanceof AppError && error.status === 429) return; // Another server has done it.
      console.error(`Job ${name} failed:`, error instanceof Error ? error.message : error);
    }
  }
  const every = (name: string, seconds: number, work: () => Promise<unknown>) => {
    void run(name, seconds, work);
    return setInterval(() => void run(name, seconds, work), seconds * 1000);
  };
  const timers = [
    every("anchor", anchorMinutes * 60, anchors.anchorAll),
    every("clean-up", DAY_SECONDS, () => cleanUp(db)),
    every("expire-jit", JIT_SWEEP_SECONDS, () => expireGrants(db)),
  ];
  return () => timers.forEach(clearInterval);
}
