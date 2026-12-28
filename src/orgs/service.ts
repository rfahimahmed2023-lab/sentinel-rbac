import { randomBytes } from "node:crypto";
import { and, asc, eq, gt, ilike, inArray, isNull, ne, or, sql } from "drizzle-orm";
import type { AccessClaims } from "../auth/access-token.js";
import { AccessDenied, AppError, forbidden, hidden, invalidLink } from "../auth/errors.js";
import type { LeakCheck } from "../auth/leaked-passwords.js";
import { hashNewPassword } from "../auth/password.js";
import { hashToken, revokeCompanySessions } from "../auth/sessions.js";
import { limitRate, limitRateByIp } from "../auth/throttle.js";
import { audit, auditedTransaction, type RequestInfo } from "../auth/trail.js";
import { type Database, setContext, type Transaction, withContext } from "../db/client.js";
import type { Permission } from "../db/permissions.js";
import {
  invitations, membershipRoles, memberships, organizations, rolePermissions, roles, userBiometrics, users,
} from "../db/schema/index.js";
import { createOutbox, type Mailer } from "../mail.js";
import { invitationEmail } from "../mail/template.js";
import { corporateName, findMember, type Member, outranks, type Power } from "./access.js";
import { createCompany } from "./create-company.js";

const HOUR = 60 * 60;
const INVITATION_LIFETIME_MS = 7 * 24 * HOUR * 1000;

/** Claims whose company has been checked against the request path. */
export interface CompanyClaims extends AccessClaims {
  organizationId: string;
}

/** Changes to a company's people take turns behind this lock. */
export const lockCompany = (tx: Transaction, organizationId: string) =>
  tx.select({ name: organizations.name, status: organizations.status }).from(organizations)
    .where(eq(organizations.id, organizationId)).for("no key update");

export async function requireAnotherOwner(tx: Transaction, target: Member) {
  if (!target.isOwner) return;
  const [other] = await tx.select({ id: memberships.id }).from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .innerJoin(membershipRoles, eq(membershipRoles.membershipId, memberships.id))
    .innerJoin(roles, eq(roles.id, membershipRoles.roleId))
    .where(and(
      eq(roles.systemRole, "owner"), eq(memberships.status, "active"), eq(users.status, "active"),
      ne(memberships.id, target.membershipId),
    )).limit(1);
  if (!other) {
    throw new AccessDenied(409, "last_owner", "A company needs at least one active Owner. Make someone else Owner first.", {
      reason: "last_owner", targetType: "membership", targetId: target.membershipId,
    });
  }
}

const isOpen = and(isNull(invitations.acceptedAt), isNull(invitations.cancelledAt));

/** Someone losing access must not leave a way back in through an invite they sent earlier. */
async function cancelInvitationsFrom(tx: Transaction, userId: string): Promise<number> {
  const cancelled = await tx.update(invitations).set({ cancelledAt: new Date() })
    .where(and(eq(invitations.invitedBy, userId), isOpen)).returning({ id: invitations.id });
  return cancelled.length;
}

/** Suspension, removal and offboarding share this. */
export async function cutOff(tx: Transaction, claims: CompanyClaims, target: Member, reason: string) {
  return {
    sessions_revoked: await revokeCompanySessions(tx, target.userId, claims.organizationId, reason),
    invitations_cancelled: await cancelInvitationsFrom(tx, target.userId),
  };
}

export type OrganizationService = ReturnType<typeof createOrganizationService>;

export function createOrganizationService({ db, mailer, appOrigin, isLeaked }: {
  db: Database;
  mailer: Mailer;
  appOrigin: string;
  isLeaked: LeakCheck;
}) {
  const { send, link } = createOutbox(mailer, appOrigin);

  const read = <T>({ organizationId, userId }: CompanyClaims, work: (tx: Transaction) => Promise<T>) =>
    withContext(db, { organizationId, userId }, work);

  /**
   * Runs a change to a company's people. Changes in one company take turns, and the actor's rights
   * are read again once it is their turn, so someone demoted a moment ago cannot slip one through.
   */
  function change<T>(
    claims: CompanyClaims, info: RequestInfo, permission: Permission,
    work: (tx: Transaction, actor: Member) => Promise<T>,
  ): Promise<T> {
    const { organizationId, userId } = claims;
    return auditedTransaction(db, claims, info, async (tx) => {
      await setContext(tx, { organizationId, userId });
      await lockCompany(tx, organizationId);
      const actor = await findMember(tx, { userId });
      if (!actor?.active) throw hidden({ reason: "not_a_member" });
      if (!actor.permissions.has(permission)) throw forbidden({ reason: "missing_permission", permission });
      return work(tx, actor);
    });
  }

  /** Finds a member the actor may act on. */
  async function targetOf(tx: Transaction, actor: Member, membershipId: string): Promise<Member> {
    const about = { targetType: "membership", targetId: membershipId };
    const target = await findMember(tx, { membershipId });
    if (!target) throw hidden({ reason: "unknown_member", ...about });
    if (!outranks(actor, target)) throw forbidden({ reason: "target_not_below_actor", ...about });
    return target;
  }

  /** Finds roles the actor may hand out. Together they must still rank below the actor. */
  async function grantable(tx: Transaction, actor: Member, roleIds: string[]) {
    const found = await tx
      .select({ id: roles.id, name: roles.name, systemRole: roles.systemRole, permission: rolePermissions.permissionKey })
      .from(roles)
      .leftJoin(rolePermissions, eq(rolePermissions.roleId, roles.id))
      .where(inArray(roles.id, roleIds));
    const names = new Map(found.map((row) => [row.id, row.name]));
    if (names.size !== roleIds.length) throw hidden({ reason: "unknown_role", roleIds });
    const power: Power = {
      isOwner: found.some((row) => row.systemRole === "owner"),
      permissions: new Set(found.flatMap((row) => (row.permission ? [row.permission as Permission] : []))),
    };
    if (!outranks(actor, power)) throw forbidden({ reason: "role_not_below_actor", roles: [...names.values()] });
    return [...names.values()].sort();
  }

  /** Turns an open invitation into a membership. */
  async function join(tx: Transaction, organizationId: string, user: { id: string; email: string }, token: string, info: RequestInfo) {
    await setContext(tx, { organizationId, userId: user.id });
    const [company] = await lockCompany(tx, organizationId);
    const [invitation] = await tx.update(invitations).set({ acceptedAt: new Date() })
      .where(and(eq(invitations.tokenHash, hashToken(token)), isOpen, gt(invitations.expiresAt, new Date())))
      .returning();
    if (!invitation || company?.status !== "active") throw invalidLink();
    if (invitation.email !== user.email) {
      throw new AccessDenied(403, "wrong_account", "This invitation is for a different email address.", {
        reason: "invitation_for_someone_else", targetType: "invitation", targetId: invitation.id,
      });
    }
    const [membership] = await tx.insert(memberships).values({ organizationId, userId: user.id })
      .onConflictDoNothing({ target: [memberships.organizationId, memberships.userId] }).returning();
    // Also covers a suspended member, who must not undo the suspension with an old invite.
    if (!membership) throw alreadyMember();
    await tx.insert(membershipRoles).values({
      organizationId, membershipId: membership.id, roleId: invitation.roleId, grantedBy: invitation.invitedBy,
    });
    await audit(tx, info, organizationId, user.id, {
      action: "members.joined", outcome: "success", targetType: "membership", targetId: membership.id,
      changes: { invitation_id: invitation.id, role_id: invitation.roleId },
    });
    return { organizationId, name: company.name };
  }

  /** The invitation's company, looked up by the link's token because no company is selected yet. */
  async function companyOfInvitation(token: string): Promise<string> {
    const { rows } = await db.execute<{ id: string | null }>(
      sql`select app.invitation_organization_id(${hashToken(token)}) as id`);
    const id = rows[0]?.id;
    if (!id) throw invalidLink();
    return id;
  }

  const alreadyMember = () => new AppError(409, "already_member", "This person already belongs to the company.");

  return {
    // -------------------------------------------------------------- Company

    async create(claims: AccessClaims, name: string, info: RequestInfo) {
      await limitRate(db, `create-org:${claims.userId}`, 10, 24 * HOUR);
      return db.transaction(async (tx) => {
        const company = await createCompany(tx, claims.userId, name);
        await audit(tx, info, company.id, claims.userId, {
          action: "org.created", outcome: "success", targetType: "organization", targetId: company.id,
          sessionId: claims.sessionId,
        });
        return company;
      });
    },

    get: (claims: CompanyClaims) => read(claims, async (tx) => {
      const [company] = await tx.select().from(organizations).where(eq(organizations.id, claims.organizationId));
      return company!;
    }),

    rename: (claims: CompanyClaims, name: string, info: RequestInfo) => change(claims, info, "org.manage", async (tx) => {
      const mine = eq(organizations.id, claims.organizationId);
      const [before] = await tx.select({ name: organizations.name }).from(organizations).where(mine);
      const [company] = await tx.update(organizations).set({ name }).where(mine).returning();
      await audit(tx, info, claims.organizationId, claims.userId, {
        action: "org.updated", outcome: "success", sessionId: claims.sessionId,
        targetType: "organization", targetId: claims.organizationId, changes: { name: { from: before!.name, to: name } },
      });
      return company!;
    }),

    /** Permanently closes a company while preserving its immutable audit log and anchors. */
    close: (claims: CompanyClaims, confirm: string, info: RequestInfo) =>
      change(claims, info, "org.manage", async (tx, actor) => {
        const { organizationId, userId } = claims;
        if (!actor.isOwner) throw forbidden({ reason: "not_an_owner" });
        const [company] = await tx.select({ id: organizations.id, name: organizations.name, slug: organizations.slug })
          .from(organizations).where(eq(organizations.id, organizationId));
        const typed = confirm.trim();
        if (!company || (typed !== company.name && typed !== company.slug)) {
          throw new AppError(400, "confirmation_mismatch", "Type the exact company name or slug to confirm closing it.");
        }
        await tx.update(organizations).set({ status: "closed" }).where(eq(organizations.id, organizationId));
        const cancelled = await tx.update(invitations).set({ cancelledAt: new Date() })
          .where(and(eq(invitations.organizationId, organizationId), isOpen)).returning({ id: invitations.id });
        const memberRows = await tx.select({ userId: memberships.userId }).from(memberships)
          .where(eq(memberships.organizationId, organizationId));
        let sessionsRevoked = 0;
        for (const member of memberRows) {
          sessionsRevoked += await revokeCompanySessions(tx, member.userId, organizationId, "organization_closed");
        }
        await audit(tx, info, organizationId, userId, {
          action: "org.closed", outcome: "success", severity: "critical", sessionId: claims.sessionId,
          targetType: "organization", targetId: organizationId,
          changes: {
            name: company.name,
            slug: company.slug,
            invitations_cancelled: cancelled.length,
            sessions_revoked: sessionsRevoked,
          },
        });
        return {
          id: organizationId,
          status: "closed" as const,
          invitationsCancelled: cancelled.length,
          sessionsRevoked,
        };
      }),

    /** The current Owner becomes an Admin and leaves Leadership, which they had as the Owner. */
    transferOwnership: (claims: CompanyClaims, membershipId: string, info: RequestInfo) =>
      change(claims, info, "org.manage", async (tx, actor) => {
        const { organizationId, userId } = claims;
        // org.manage can be part of a custom role, but only an Owner can give ownership away.
        if (!actor.isOwner) throw forbidden({ reason: "not_an_owner" });
        const target = await targetOf(tx, actor, membershipId);
        if (!target.active || target.membershipId === actor.membershipId) {
          throw new AppError(409, "invalid_new_owner", "Choose another active member.");
        }
        const system = await tx.select({ id: roles.id, systemRole: roles.systemRole }).from(roles)
          .where(inArray(roles.systemRole, ["owner", "admin"]));
        const roleId = (name: string) => system.find((role) => role.systemRole === name)!.id;
        await tx.delete(membershipRoles).where(eq(membershipRoles.membershipId, actor.membershipId));
        await tx.delete(membershipRoles).where(eq(membershipRoles.membershipId, membershipId));
        await tx.insert(membershipRoles).values([
          { organizationId, membershipId, roleId: roleId("owner"), grantedBy: userId },
          { organizationId, membershipId: actor.membershipId, roleId: roleId("admin"), grantedBy: userId },
        ]);
        const left = await tx.update(memberships).set({
          workspaceTier: "member",
          // "executive" came with the ownership. Any other department is where someone placed them.
          department: sql`case ${memberships.department} when 'executive' then 'engineering' else ${memberships.department} end`,
        }).where(and(eq(memberships.id, actor.membershipId), eq(memberships.workspaceTier, "leadership"))).returning({ id: memberships.id });
        const invitationsCancelled = await cancelInvitationsFrom(tx, userId);
        await audit(tx, info, organizationId, userId, {
          action: "org.ownership_transferred", outcome: "success", severity: "warning", sessionId: claims.sessionId,
          targetType: "membership", targetId: membershipId,
          changes: { from: actor.membershipId, to: membershipId, invitations_cancelled: invitationsCancelled, left_leadership: left.length > 0 },
        });
      }),

    // -------------------------------------------------------------- Members

    listMembers: (claims: CompanyClaims, page: { limit: number; after?: string | undefined; search?: string | undefined }) =>
      read(claims, async (tx) => {
        const like = page.search && `%${page.search.replace(/[\\%_]/g, "\\$&")}%`;
        const rows = await tx.select({
          id: memberships.id, userId: users.id, name: corporateName, email: users.email, avatarUrl: memberships.avatarUrl,
          status: memberships.status, joinedAt: memberships.createdAt,
          roles: sql<{ id: string; name: string }[]>`(
            select coalesce(json_agg(json_build_object('id', r.id, 'name', r.name) order by r.name), '[]')
            from membership_roles mr join roles r on r.id = mr.role_id where mr.membership_id = ${memberships.id})`,
        }).from(memberships)
          .innerJoin(users, eq(users.id, memberships.userId))
          .where(and(
            eq(memberships.organizationId, claims.organizationId),
            page.after ? gt(memberships.id, page.after) : undefined,
            like ? or(ilike(corporateName, like), ilike(users.email, like)) : undefined,
          ))
          .orderBy(asc(memberships.id)).limit(page.limit + 1);
        const members = rows.slice(0, page.limit);
        return { members, next: rows.length > page.limit ? members.at(-1)!.id : null };
      }),

    setRoles: (claims: CompanyClaims, membershipId: string, roleIds: string[], info: RequestInfo) =>
      change(claims, info, "roles.assign", async (tx, actor) => {
        if (roleIds.length !== 1) {
          throw new AppError(400, "single_role_only", "Each person can hold only one role per company.");
        }
        const { organizationId, userId } = claims;
        const target = await targetOf(tx, actor, membershipId);
        const to = await grantable(tx, actor, roleIds);
        const staysOwner = (await tx.select({ id: roles.id }).from(roles)
          .where(and(inArray(roles.id, roleIds), eq(roles.systemRole, "owner")))).length > 0;
        if (!staysOwner) await requireAnotherOwner(tx, target);

        await tx.delete(membershipRoles).where(eq(membershipRoles.membershipId, membershipId));
        await tx.insert(membershipRoles)
          .values(roleIds.map((roleId) => ({ organizationId, membershipId, roleId, grantedBy: userId })));
        const invitationsCancelled = await cancelInvitationsFrom(tx, target.userId);
        await audit(tx, info, organizationId, userId, {
          action: "members.roles_changed", outcome: "success", severity: "warning", sessionId: claims.sessionId,
          targetType: "membership", targetId: membershipId,
          changes: { roles: { from: target.roleNames.sort(), to }, invitations_cancelled: invitationsCancelled },
        });
      }),

    setStatus: (claims: CompanyClaims, membershipId: string, status: Member["status"], info: RequestInfo) =>
      change(claims, info, "members.update", async (tx, actor) => {
        const target = await targetOf(tx, actor, membershipId);
        if (target.status === status) return;
        if (status === "suspended") await requireAnotherOwner(tx, target);
        if (status === "active" && target.offboarded) {
          throw new AccessDenied(409, "offboarded", "This person was offboarded by HR. Remove them, then invite them again.", {
            reason: "offboarded", targetType: "membership", targetId: membershipId,
          });
        }
        await tx.update(memberships).set({ status }).where(eq(memberships.id, membershipId));
        const effects = status === "suspended" ? await cutOff(tx, claims, target, "member_suspended") : {};
        await audit(tx, info, claims.organizationId, claims.userId, {
          action: status === "suspended" ? "members.suspended" : "members.reactivated",
          outcome: "success", severity: "warning", sessionId: claims.sessionId,
          targetType: "membership", targetId: membershipId, changes: { user_id: target.userId, ...effects },
        });
      }),

    remove: (claims: CompanyClaims, membershipId: string, info: RequestInfo) =>
      change(claims, info, "members.remove", async (tx, actor) => {
        const target = await targetOf(tx, actor, membershipId);
        await requireAnotherOwner(tx, target);
        const effects = await cutOff(tx, claims, target, "member_removed");
        await tx.delete(memberships).where(eq(memberships.id, membershipId));
        await audit(tx, info, claims.organizationId, claims.userId, {
          action: "members.removed", outcome: "success", severity: "warning", sessionId: claims.sessionId,
          targetType: "membership", targetId: membershipId,
          changes: { user_id: target.userId, roles: target.roleNames.sort(), ...effects },
        });
      }),

    /**
     * Tier-4 recovery for locked-out employees (e.g., lost phone + injured finger).
     * Owner-only; requires Owner password step-up + Owner biometric verification at the route layer.
     */
    resetMemberBiometrics: (claims: CompanyClaims, membershipId: string, info: RequestInfo) =>
      change(claims, info, "members.update", async (tx, actor) => {
        if (!actor.isOwner) throw forbidden({ reason: "not_an_owner" });
        const target = await targetOf(tx, actor, membershipId);
        const removed = await tx.delete(userBiometrics)
          .where(eq(userBiometrics.userId, target.userId))
          .returning({ id: userBiometrics.id });
        const sessionsRevoked = await revokeCompanySessions(tx, target.userId, claims.organizationId, "biometrics_reset");
        await audit(tx, info, claims.organizationId, claims.userId, {
          action: "members.biometrics_reset",
          outcome: "success",
          severity: "warning",
          sessionId: claims.sessionId,
          targetType: "membership",
          targetId: membershipId,
          changes: {
            user_id: target.userId,
            devices_removed: removed.length,
            sessions_revoked: sessionsRevoked,
          },
        });
        return { devicesRemoved: removed.length, sessionsRevoked };
      }),

    listRoles: (claims: CompanyClaims) => read(claims, (tx) =>
      tx.select({
        id: roles.id, name: roles.name, description: roles.description, systemRole: roles.systemRole,
        permissions: sql<Permission[]>`coalesce(array_agg(${rolePermissions.permissionKey} order by ${rolePermissions.permissionKey})
          filter (where ${rolePermissions.permissionKey} is not null), '{}')`,
      }).from(roles)
        .leftJoin(rolePermissions, eq(rolePermissions.roleId, roles.id))
        .where(eq(roles.organizationId, claims.organizationId))
        .groupBy(roles.id).orderBy(asc(roles.systemRole), asc(roles.name))),

    // -------------------------------------------------------------- Invitations

    listInvitations: (claims: CompanyClaims) => read(claims, (tx) =>
      tx.select({
        id: invitations.id, email: invitations.email, roleId: invitations.roleId, invitedBy: invitations.invitedBy,
        createdAt: invitations.createdAt, expiresAt: invitations.expiresAt,
      }).from(invitations)
        .where(and(eq(invitations.organizationId, claims.organizationId), isOpen))
        .orderBy(asc(invitations.id))),

    /**
     * The answer never says whether the email has an account elsewhere. Inviting the same address
     * again replaces the earlier invite.
     */
    async invite(claims: CompanyClaims, input: { email: string; roleId: string }, info: RequestInfo) {
      await limitRate(db, `invite:${claims.userId}`, 50, HOUR);
      const token = randomBytes(32).toString("base64url");
      const { invitation, company } = await change(claims, info, "members.invite", async (tx, actor) => {
        const { organizationId, userId } = claims;
        const [role] = await grantable(tx, actor, [input.roleId]);
        const [existing] = await tx.select({ id: memberships.id }).from(memberships)
          .innerJoin(users, eq(users.id, memberships.userId)).where(eq(users.email, input.email));
        if (existing) throw alreadyMember();

        const open = and(eq(invitations.email, input.email), isOpen);
        const [earlier] = await tx.select().from(invitations).where(open);
        if (earlier) {
          await grantable(tx, actor, [earlier.roleId]);
          await tx.update(invitations).set({ cancelledAt: new Date() }).where(open);
        }
        const [created] = await tx.insert(invitations).values({
          organizationId, email: input.email, roleId: input.roleId, tokenHash: hashToken(token),
          invitedBy: userId, expiresAt: new Date(Date.now() + INVITATION_LIFETIME_MS),
        }).returning({ id: invitations.id, email: invitations.email, roleId: invitations.roleId, expiresAt: invitations.expiresAt });
        const [company] = await tx.select({ name: organizations.name }).from(organizations);
        await audit(tx, info, organizationId, userId, {
          action: "members.invited", outcome: "success", sessionId: claims.sessionId,
          targetType: "invitation", targetId: created!.id,
          changes: { role, ...(earlier && { replaces: earlier.id }) },
        });
        return { invitation: created!, company: company!.name };
      });
      send({ to: input.email, ...invitationEmail(company, link("invitation", token)) });
      return invitation;
    },

    cancelInvitation: (claims: CompanyClaims, invitationId: string, info: RequestInfo) =>
      change(claims, info, "members.invite", async (tx, actor) => {
        const which = and(eq(invitations.id, invitationId), isOpen);
        const [invitation] = await tx.select().from(invitations).where(which);
        const target = { targetType: "invitation", targetId: invitationId };
        if (!invitation) throw hidden({ reason: "unknown_invitation", ...target });
        await grantable(tx, actor, [invitation.roleId]);
        await tx.update(invitations).set({ cancelledAt: new Date() }).where(which);
        await audit(tx, info, claims.organizationId, claims.userId, {
          action: "members.invite_cancelled", outcome: "success", sessionId: claims.sessionId, ...target,
        });
      }),

    /** For someone who already has an account and is signed in. */
    async acceptInvitation(claims: AccessClaims, token: string, info: RequestInfo) {
      const organizationId = await companyOfInvitation(token);
      return auditedTransaction(db, claims, info, async (tx) => {
        const [user] = await tx.select({ id: users.id, email: users.email }).from(users).where(eq(users.id, claims.userId));
        return join(tx, organizationId, user!, token, info);
      });
    },

    /** For someone new. The link came by email, so it also confirms the address. */
    async registerFromInvitation(input: { token: string; name: string; password: string }, info: RequestInfo) {
      await limitRateByIp(db, "invitation", info.ip, 100, HOUR);
      const organizationId = await companyOfInvitation(input.token);
      const { passwordHash } = await hashNewPassword(input.password, isLeaked);
      return db.transaction(async (tx) => {
        await setContext(tx, { organizationId });
        const [invitation] = await tx.select({ email: invitations.email }).from(invitations)
          .where(and(eq(invitations.tokenHash, hashToken(input.token)), isOpen, gt(invitations.expiresAt, new Date())));
        if (!invitation) throw invalidLink();
        const [user] = await tx.insert(users)
          .values({ email: invitation.email, name: input.name, passwordHash, emailVerifiedAt: new Date() })
          .onConflictDoNothing({ target: users.email }).returning({ id: users.id, email: users.email });
        if (!user) throw new AppError(409, "account_exists", "You already have an account. Sign in, then open the link again.");
        return join(tx, organizationId, user, input.token, info);
      });
    },
  };
}
