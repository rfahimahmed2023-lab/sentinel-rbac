/** The HR kill-switch. One transaction ends everything a person holds in one company, or nothing happens at all. */
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { AppError, forbidden, hidden } from "../auth/errors.js";
import { audit, auditedTransaction, type RequestInfo } from "../auth/trail.js";
import { type Database, setContext } from "../db/client.js";
import { deskSessions, jitAccessRequests, memberships, refreshTokens, sessions } from "../db/schema/index.js";
import { findMember } from "../orgs/access.js";
import { type CompanyClaims, cutOff, lockCompany, requireAnotherOwner } from "../orgs/service.js";
import { isPeopleAuthority } from "./pdp.js";
import { enter } from "./pep-proxy.js";

export function createOffboarding({ db }: { db: Database }) {
  /** Call only behind the enforcement point, which has checked the password step-up. */
  return (claims: CompanyClaims, membershipId: string, info: RequestInfo) =>
    auditedTransaction(db, claims, info, async (tx) => {
      const { organizationId } = claims;
      const about = { targetType: "membership", targetId: membershipId };
      // The lock first, so that two people offboarding each other take turns. Then the actor again, as they are now.
      await setContext(tx, claims);
      await lockCompany(tx, organizationId);
      const actor = await enter(tx, claims);
      if (!isPeopleAuthority(actor)) throw forbidden({ reason: "offboard.not_authorized", ...about });

      const target = await findMember(tx, { membershipId });
      if (!target) throw hidden({ reason: "unknown_member", ...about });
      if (membershipId === actor.id) throw new AppError(409, "cannot_offboard_yourself", "Ask someone else to offboard you.");
      if (target.offboarded) throw new AppError(409, "already_offboarded", "This person has already been offboarded.");
      const [standing] = await tx.select({ tier: memberships.workspaceTier }).from(memberships).where(eq(memberships.id, membershipId));
      if (actor.workspaceTier !== "leadership" && (standing!.tier === "leadership" || target.isOwner)) {
        throw forbidden({ reason: "target_not_below_actor", ...about });
      }
      await requireAnotherOwner(tx, target);

      const [gone] = await tx.update(memberships)
        .set({ status: "suspended", offboardedAt: sql`now()`, tokenVersion: sql`${memberships.tokenVersion} + 1` })
        .where(eq(memberships.id, membershipId))
        .returning({ offboardedAt: memberships.offboardedAt, tokenVersion: memberships.tokenVersion });
      // Before their sessions: a refresh locks the token and then the session, and the other order could deadlock with it.
      const spent = await tx.update(refreshTokens).set({ usedAt: sql`now()` })
        .where(and(isNull(refreshTokens.usedAt), inArray(refreshTokens.sessionId, tx.select({ id: sessions.id }).from(sessions)
          .where(and(eq(sessions.userId, target.userId), eq(sessions.activeOrganizationId, organizationId), isNull(sessions.revokedAt))))))
        .returning({ id: refreshTokens.id });
      const effects = await cutOff(tx, claims, target, "hr_offboarded");
      const desks = await tx.update(deskSessions).set({ clockedOutAt: sql`now()` })
        .where(and(eq(deskSessions.membershipId, membershipId), isNull(deskSessions.clockedOutAt))).returning({ id: deskSessions.id });
      const grants = await tx.update(jitAccessRequests).set({ status: "revoked", revokedAt: sql`now()` })
        .where(and(eq(jitAccessRequests.requesterMembershipId, membershipId), inArray(jitAccessRequests.status, ["pending", "approved"])))
        .returning({ id: jitAccessRequests.id });

      await audit(tx, info, organizationId, claims.userId, {
        action: "members.offboarded", outcome: "success", severity: "critical", sessionId: claims.sessionId, ...about,
        changes: {
          user_id: target.userId, token_version: gone!.tokenVersion, ...effects, refresh_tokens_revoked: spent.length,
          desk_sessions_closed: desks.length, jit_grants_revoked: grants.length,
        },
      });
      return {
        membershipId, offboardedAt: gone!.offboardedAt, tokenVersion: gone!.tokenVersion, sessionsRevoked: effects.sessions_revoked,
        refreshTokensRevoked: spent.length, deskSessionsClosed: desks.length, jitGrantsRevoked: grants.length,
      };
    });
}
