import { type Context, Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { cors } from "hono/cors";
import { secureHeaders } from "hono/secure-headers";
import { z } from "zod";
import type { AuditService } from "../audit/service.js";
import type { AccessClaims } from "../auth/access-token.js";
import { AccessDenied, AppError, forbidden, notFound, notSignedIn } from "../auth/errors.js";
import type { AuthService, SignedIn } from "../auth/service.js";
import { SESSION_LIFETIME_MS } from "../auth/sessions.js";
import type { RequestInfo } from "../auth/trail.js";
import type { Member } from "../orgs/access.js";
import type { CompanyClaims, OrganizationService } from "../orgs/service.js";
import { type CompanyRoute, companyRoutes } from "./company-routes.js";
import { anyPassword, body, email, newPassword, shortText, token } from "./input.js";

export type AppEnv = {
  Variables: {
    info: RequestInfo;
    /** Set once the access token has been checked. */
    claims: AccessClaims;
    /** Set by guard(), for company routes only. */
    company: CompanyClaims;
    member: Member;
  };
};

const schemas = {
  register: z.strictObject({ email, name: shortText, password: newPassword, organizationName: shortText }),
  login: z.strictObject({ email, password: anyPassword }),
  verifyEmail: z.strictObject({ token, password: anyPassword }),
  forgot: z.strictObject({ email }),
  reset: z.strictObject({ token, password: newPassword }),
  switchOrganization: z.strictObject({ organizationId: z.uuid() }),
  stepUp: z.strictObject({ password: anyPassword }),
  acceptInvitation: z.strictObject({ token }),
  joinFromInvitation: z.strictObject({ token, name: shortText, password: newPassword }),
  createCompany: z.strictObject({ name: shortText }),
};

export interface AppOptions {
  auth: AuthService;
  orgs: OrganizationService;
  audit: AuditService;
  appOrigin: string;
  clientIp: (c: Context) => string;
}

export function createApp({ auth, orgs, audit, appOrigin, clientIp }: AppOptions) {
  const app = new Hono<AppEnv>();

  // Any request with a side effect must come from the dashboard's own pages. Together with
  // SameSite=Strict this stops other sites from using a visitor's refresh cookie. A missing
  // Origin is refused as well, because browsers always send it on these requests.
  const fromDashboard: MiddlewareHandler = async (c, next) => {
    if (c.req.method !== "GET" && c.req.header("origin") !== appOrigin) {
      throw new AppError(403, "wrong_origin", "This request did not come from the dashboard.");
    }
    await next();
  };

  const signedIn: MiddlewareHandler<AppEnv> = async (c, next) => {
    const [scheme, accessToken] = (c.req.header("authorization") ?? "").split(" ");
    if (scheme?.toLowerCase() !== "bearer" || !accessToken) throw notSignedIn();
    c.set("claims", await auth.authenticate(accessToken));
    await next();
  };

  /**
   * The only way into a company route. In order: the token must be for this company and the user an
   * active member (404), the member must hold the route's permission (403), and dangerous routes
   * need a fresh password check (403). Only then does the handler run or read the request body.
   */
  const guard = (route: CompanyRoute) => async (c: Context<AppEnv>) => {
    const { claims, info } = c.var;
    const parsed = z.uuid().safeParse(c.req.param("orgId"));
    if (!parsed.success) throw notFound();
    const organizationId = parsed.data.toLowerCase();
    const member = await auth.authorizeCompany(claims, organizationId, info);

    const at = { method: route.method, path: route.path };
    if (route.permission !== "any member" && !member.permissions.has(route.permission)) {
      return auth.deny(claims, info, forbidden({ reason: "missing_permission", permission: route.permission, ...at }));
    }
    if (route.stepUp && !(await auth.hasSteppedUp(claims, c.req.header("x-step-up-token") ?? ""))) {
      return auth.deny(claims, info, new AccessDenied(403, "step_up_required", "Enter your password again to continue.", {
        reason: "step_up_required", ...at,
      }));
    }
    c.set("company", { ...claims, organizationId });
    c.set("member", member);
    return route.handle(c);
  };

  const cookie = {
    name: "sentinel_refresh",
    options: { httpOnly: true, secure: appOrigin.startsWith("https://"), sameSite: "Strict", path: "/v1/auth" },
  } as const;

  function sendTokens(c: Context, { refreshToken, ...visible }: SignedIn) {
    setCookie(c, cookie.name, refreshToken, { ...cookie.options, maxAge: SESSION_LIFETIME_MS / 1000 });
    return c.json(visible);
  }

  app.use(secureHeaders());
  app.use(cors({
    origin: appOrigin, credentials: true, maxAge: 600,
    exposeHeaders: ["Retry-After", "X-Request-Id", "Content-Disposition", "X-Event-Count"],
  }));
  app.use(bodyLimit({ maxSize: 64 * 1024 }));
  app.use(async (c, next) => {
    c.set("info", {
      ip: clientIp(c), userAgent: c.req.header("user-agent")?.slice(0, 500) ?? null, requestId: crypto.randomUUID(),
    });
    c.header("X-Request-Id", c.var.info.requestId);
    c.header("Cache-Control", "no-store");
    await next();
  });
  app.use(fromDashboard);

  app.notFound((c) => c.json({ error: { code: "not_found", message: "Not found." } }, 404));
  app.onError((error, c) => {
    if (error instanceof AppError) {
      if (error.retryAfterSeconds) c.header("Retry-After", String(error.retryAfterSeconds));
      return c.json({ error: { code: error.code, message: error.message } }, error.status);
    }
    console.error(`Request ${c.var.info?.requestId} failed:`, error);
    return c.json({ error: { code: "internal", message: "Something went wrong." } }, 500);
  });

  const checkEmail = { message: "Check your email to continue." };

  const authRoutes = new Hono<AppEnv>()
    .post("/register", async (c) => {
      await auth.register(await body(c, schemas.register), c.var.info);
      return c.json(checkEmail, 202);
    })
    .post("/verify-email", async (c) => sendTokens(c, await auth.verifyEmail(await body(c, schemas.verifyEmail), c.var.info)))
    .post("/login", async (c) => sendTokens(c, await auth.login(await body(c, schemas.login), c.var.info)))
    .post("/password/forgot", async (c) => {
      await auth.forgotPassword((await body(c, schemas.forgot)).email, c.var.info);
      return c.json(checkEmail, 202);
    })
    .post("/password/reset", async (c) => {
      await auth.resetPassword(await body(c, schemas.reset), c.var.info);
      return c.body(null, 204);
    })
    .post("/refresh", async (c) => {
      const refreshToken = getCookie(c, cookie.name);
      if (!refreshToken) throw notSignedIn();
      return sendTokens(c, await auth.refresh(refreshToken, c.var.info));
    })
    .post("/logout", async (c) => {
      const refreshToken = getCookie(c, cookie.name);
      if (refreshToken) await auth.logout(refreshToken, c.var.info);
      deleteCookie(c, cookie.name, cookie.options);
      return c.body(null, 204);
    })
    .get("/me", signedIn, async (c) => c.json(await auth.me(c.var.claims)))
    .post("/switch-organization", signedIn, async (c) => {
      const { organizationId } = await body(c, schemas.switchOrganization);
      return c.json(await auth.switchOrganization(c.var.claims, organizationId.toLowerCase(), c.var.info));
    })
    .post("/step-up", signedIn, async (c) =>
      c.json(await auth.stepUp(c.var.claims, (await body(c, schemas.stepUp)).password, c.var.info)))
    .post("/invitations/accept", signedIn, async (c) => {
      const { token } = await body(c, schemas.acceptInvitation);
      return c.json(await orgs.acceptInvitation(c.var.claims, token, c.var.info));
    })
    .post("/invitations/register", async (c) =>
      c.json(await orgs.registerFromInvitation(await body(c, schemas.joinFromInvitation), c.var.info), 201))
    .get("/sessions", signedIn, async (c) => c.json({ sessions: await auth.listSessions(c.var.claims) }))
    .delete("/sessions/:id", signedIn, async (c) => {
      const id = z.uuid().safeParse(c.req.param("id"));
      if (!id.success) throw notFound();
      await auth.endSession(c.var.claims, id.data, c.var.info);
      return c.body(null, 204);
    });

  const orgRoutes = new Hono<AppEnv>().use(signedIn);
  orgRoutes.post("/", async (c) =>
    c.json(await orgs.create(c.var.claims, (await body(c, schemas.createCompany)).name, c.var.info), 201));
  for (const route of companyRoutes(orgs, audit)) {
    orgRoutes.on(route.method, `/:orgId${route.path === "/" ? "" : route.path}`, guard(route));
  }

  return app.route("/v1/auth", authRoutes).route("/v1/orgs", orgRoutes);
}
