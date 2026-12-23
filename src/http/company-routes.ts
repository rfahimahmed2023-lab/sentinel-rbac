import type { Context } from "hono";
import { z } from "zod";
import { exportFile } from "../audit/export.js";
import type { AuditService } from "../audit/service.js";
import { hidden } from "../auth/errors.js";
import type { Permission } from "../db/permissions.js";
import { auditSeverity } from "../db/schema/index.js";
import type { OrganizationService } from "../orgs/service.js";
import type { AppEnv } from "./app.js";
import { body, email, query, shortText } from "./input.js";

/**
 * One endpoint under /v1/orgs/{orgId}. `permission` is required, so a route cannot be added
 * without saying who may use it. Tests run every row against every role.
 */
export interface CompanyRoute {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  permission: Permission | "any member";
  /** Needs a password check from the last five minutes. */
  stepUp?: true;
  /** Needs a fresh device biometric (Touch ID / Face ID / Fingerprint) verification. */
  biometric?: true;
  /** Open to the shared demo accounts although it is not a GET. It must change nothing but the audit log. */
  demo?: true;
  handle: (c: Context<AppEnv>) => Promise<Response>;
}

/** Plain dates are refused, because they leave the time zone open. */
const moment = z.iso.datetime({ offset: true }).transform((text) => new Date(text))
  .pipe(z.date().min(new Date("2000-01-01")).max(new Date("2100-01-01")));

const auditFilters = {
  action: z.string().max(100).regex(/^[a-z_]+([.][a-z_]+)+$/, "Use a full action name such as members.removed").optional(),
  actorId: z.uuid().optional(),
  severity: z.enum(auditSeverity.enumValues).optional(),
  /** Included. */
  from: moment.optional(),
  /** Not included, so back-to-back ranges never share an event. */
  to: moment.optional(),
};
const inOrder = ({ from, to }: { from?: Date | undefined; to?: Date | undefined }) => !from || !to || from < to;
const orderError = { path: ["from"], message: "Must be before to" };

const schemas = {
  auditPage: z.strictObject({
    ...auditFilters,
    limit: z.coerce.number().int().min(1).max(100).default(50),
    cursor: z.string().regex(/^\d{1,16}_\d{1,15}$/, "Use the next value of the previous page").optional(),
  }).refine(inOrder, orderError),
  auditExport: z.strictObject({ ...auditFilters, format: z.enum(["json", "csv"]) }).refine(inOrder, orderError),
  company: z.strictObject({ name: shortText }),
  closeCompany: z.strictObject({ confirm: shortText }),
  transfer: z.strictObject({ membershipId: z.uuid() }),
  roles: z.strictObject({
    roleIds: z.array(z.uuid()).length(1, "Each person can hold only one role per company."),
  }),
  status: z.strictObject({ status: z.enum(["active", "suspended"]) }),
  invitation: z.strictObject({ email, roleId: z.uuid() }),
  memberPage: z.strictObject({
    limit: z.coerce.number().int().min(1).max(100).default(50),
    after: z.uuid().optional(),
    search: shortText.optional(),
  }),
};

/** A malformed id gets the same answer as an unknown one. */
function id(c: Context, name: string): string {
  const parsed = z.uuid().safeParse(c.req.param(name));
  if (!parsed.success) throw hidden({ reason: "malformed_id" });
  return parsed.data;
}

export function companyRoutes(orgs: OrganizationService, audit: AuditService): CompanyRoute[] {
  const done = (c: Context) => c.body(null, 204);
  return [
    { method: "GET", path: "/", permission: "org.read",
      handle: async (c) => c.json(await orgs.get(c.var.company)) },
    { method: "PATCH", path: "/", permission: "org.manage",
      handle: async (c) => c.json(await orgs.rename(c.var.company, (await body(c, schemas.company)).name, c.var.info)) },
    { method: "DELETE", path: "/", permission: "org.manage", stepUp: true, biometric: true,
      handle: async (c) => c.json(await orgs.close(c.var.company, (await body(c, schemas.closeCompany)).confirm, c.var.info)) },
    { method: "POST", path: "/transfer-ownership", permission: "org.manage", stepUp: true, biometric: true,
      handle: async (c) => {
        const { membershipId } = await body(c, schemas.transfer);
        await orgs.transferOwnership(c.var.company, membershipId, c.var.info);
        return done(c);
      } },

    { method: "GET", path: "/me/permissions", permission: "any member",
      handle: async (c) => c.json({ permissions: [...c.var.member.permissions].sort() }) },

    { method: "GET", path: "/members", permission: "members.read",
      handle: async (c) => c.json(await orgs.listMembers(c.var.company, query(c, schemas.memberPage))) },
    { method: "PUT", path: "/members/:id/roles", permission: "roles.assign", stepUp: true,
      handle: async (c) => {
        await orgs.setRoles(c.var.company, id(c, "id"), (await body(c, schemas.roles)).roleIds, c.var.info);
        return done(c);
      } },
    { method: "PATCH", path: "/members/:id", permission: "members.update", stepUp: true,
      handle: async (c) => {
        await orgs.setStatus(c.var.company, id(c, "id"), (await body(c, schemas.status)).status, c.var.info);
        return done(c);
      } },
    { method: "DELETE", path: "/members/:id", permission: "members.remove", stepUp: true,
      handle: async (c) => {
        await orgs.remove(c.var.company, id(c, "id"), c.var.info);
        return done(c);
      } },
    { method: "POST", path: "/members/:id/reset-biometrics", permission: "members.update", stepUp: true, biometric: true,
      handle: async (c) => c.json(await orgs.resetMemberBiometrics(c.var.company, id(c, "id"), c.var.info)) },

    { method: "GET", path: "/roles", permission: "roles.read",
      handle: async (c) => c.json({ roles: await orgs.listRoles(c.var.company) }) },

    { method: "GET", path: "/invitations", permission: "members.invite",
      handle: async (c) => c.json({ invitations: await orgs.listInvitations(c.var.company) }) },
    { method: "POST", path: "/invitations", permission: "members.invite", stepUp: true,
      handle: async (c) => c.json(await orgs.invite(c.var.company, await body(c, schemas.invitation), c.var.info), 201) },
    { method: "DELETE", path: "/invitations/:id", permission: "members.invite",
      handle: async (c) => {
        await orgs.cancelInvitation(c.var.company, id(c, "id"), c.var.info);
        return done(c);
      } },

    { method: "GET", path: "/audit-events", permission: "audit.read",
      handle: async (c) => {
        const { limit, cursor, ...filters } = query(c, schemas.auditPage);
        return c.json(await audit.list(c.var.company, filters, { limit, cursor }));
      } },
    // These write to the log themselves, so they are POST: a link or a prefetch cannot trigger them.
    { method: "POST", path: "/audit-events/verify", permission: "audit.read", demo: true,
      handle: async (c) => c.json(await audit.verify(c.var.company, c.var.info)) },
    { method: "POST", path: "/audit-events/anchor", permission: "audit.read", demo: true,
      handle: async (c) => c.json(await audit.anchor(c.var.company, c.var.info)) },
    { method: "POST", path: "/audit-events/export", permission: "audit.export", stepUp: true, demo: true,
      handle: async (c) => {
        const { format, ...filters } = await body(c, schemas.auditExport);
        const file = exportFile(format, await audit.startExport(c.var.company, filters, format, c.var.info));
        return c.body(file.stream, 200, file.headers);
      } },
  ];
}
