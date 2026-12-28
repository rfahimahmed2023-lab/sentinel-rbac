/** The corporate identity: the name and photo a person has in one company. HR's Department Admin and Leadership govern it, and Leadership alone its own. */
import { eq } from "drizzle-orm";
import type { Context } from "hono";
import { z } from "zod";
import { AppError, forbidden, hidden } from "../auth/errors.js";
import { limitRateByPerson } from "../auth/throttle.js";
import type { Database, Transaction } from "../db/client.js";
import { memberships, users } from "../db/schema/index.js";
import type { AppEnv } from "../http/app.js";
import { avatar, body, isUuid, notEmpty, shortText } from "../http/input.js";
import { corporateName, findMember } from "../orgs/access.js";
import { lockCompany } from "../orgs/service.js";
import { isPeopleAuthority } from "./pdp.js";
import { enter, type PolicyRoute } from "./pep-proxy.js";

/** From v1, when everyone could change their own photo. It stays, so that trying it is decided and logged like the rest. */
export const OWN_AVATAR_PATH = "/v1/auth/me/avatar";
export const IDENTITY_PATH = "/api/v2/ems/members/:membershipId/identity";

const schemas = {
  identity: z.strictObject({ name: shortText.optional(), avatarUrl: avatar.nullable().optional() }).refine(notEmpty, { message: "Change at least one field" }),
  avatar: z.strictObject({ avatarUrl: avatar }),
};

/** The person, and whether only Leadership may change them. */
async function subject(tx: Transaction, membershipId: string) {
  const target = await findMember(tx, { membershipId });
  const [place] = await tx.select({ tier: memberships.workspaceTier }).from(memberships).where(eq(memberships.id, membershipId));
  return target && { ...target, inLeadership: target.isOwner || place!.tier === "leadership" };
}

/** What the log may hold of a photo: never the picture. */
function describePhoto(url: string | null) {
  if (!url) return null;
  const [type, data] = url.slice("data:".length).split(";base64,") as [string, string];
  return { type, bytes: Buffer.byteLength(data, "base64") };
}

export function identityRoutes(db: Database): PolicyRoute[] {
  async function update(c: Context<AppEnv>, membershipId: string, to: { name?: string | undefined; avatarUrl?: string | null | undefined }) {
    const { claims, run, log } = c.var.admission;
    if (to.avatarUrl !== undefined) await limitRateByPerson(db, "avatar", claims, 20, 60 * 60);
    if (to.name !== undefined) await limitRateByPerson(db, "identity-name", claims, 60, 60 * 60);
    return run(async (tx) => {
      const about = { targetType: "membership", targetId: membershipId };
      // Placements, offboardings and this take turns. Then the actor again, as they are now.
      await lockCompany(tx, claims.organizationId);
      const actor = await enter(tx, claims);
      if (!isPeopleAuthority(actor)) throw forbidden({ reason: "identity.not_authorized", ...about });
      const target = await subject(tx, membershipId);
      if (!target) throw hidden({ reason: "unknown_member", ...about });
      if (target.inLeadership && actor.workspaceTier !== "leadership" && membershipId !== actor.id) throw forbidden({ reason: "identity.leadership_only", ...about });
      if (target.offboarded) throw new AppError(409, "already_offboarded", "This person has been offboarded.");

      const mine = eq(memberships.id, membershipId);
      const [from] = await tx.select({ name: corporateName, avatarUrl: memberships.avatarUrl })
        .from(memberships).innerJoin(users, eq(users.id, memberships.userId)).where(mine);
      const now = { name: to.name ?? from!.name, avatarUrl: to.avatarUrl === undefined ? from!.avatarUrl : to.avatarUrl };
      const [renamed, pictured] = [now.name !== from!.name, now.avatarUrl !== from!.avatarUrl];
      if (renamed || pictured) {
        await tx.update(memberships).set({ ...(renamed && { name: now.name }), ...(pictured && { avatarUrl: now.avatarUrl }) }).where(mine);
      }
      const person = { targetType: "user", targetId: target.userId };
      if (renamed) await log(tx, { action: "identity.name_updated", ...person, changes: { membership_id: membershipId, from: from!.name, to: now.name } });
      if (pictured) {
        await log(tx, {
          action: now.avatarUrl ? "identity.avatar_updated" : "identity.avatar_removed", ...person,
          changes: { membership_id: membershipId, from: describePhoto(from!.avatarUrl), to: describePhoto(now.avatarUrl) },
        });
      }
      return { membershipId, ...now };
    });
  }

  return [
    { method: "PATCH", path: IDENTITY_PATH, action: "identity.update",
      target: ({ membershipId }) => (isUuid(membershipId) ? "hr" : undefined),
      facts: async (tx, _c, params) => {
        const subjectMembershipId = params.membershipId!.toLowerCase();
        return { subjectMembershipId, subjectInLeadership: (await subject(tx, subjectMembershipId))?.inLeadership ?? false };
      },
      handle: async (c) => c.json(await update(c, c.req.param("membershipId")!.toLowerCase(), await body(c, schemas.identity))) },

    { method: "PATCH", path: OWN_AVATAR_PATH, action: "identity.update", target: () => "hr",
      handle: async (c) => {
        const { avatarUrl } = await update(c, c.var.admission.membership.id, await body(c, schemas.avatar));
        return c.json({ avatarUrl });
      } },

    { method: "DELETE", path: OWN_AVATAR_PATH, action: "identity.update", target: () => "hr",
      handle: async (c) => {
        await update(c, c.var.admission.membership.id, { avatarUrl: null });
        return c.body(null, 204);
      } },
  ];
}
