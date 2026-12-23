import { setTimeout as sleep } from "node:timers/promises";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { cors } from "hono/cors";
import { routePath } from "hono/route";
import { secureHeaders } from "hono/secure-headers";
import { z } from "zod";
import type { AuditService } from "../audit/service.js";
import type { AccessClaims } from "../auth/access-token.js";
import { AccessDenied, AppError, demoRefusal, forbidden, notFound, notSignedIn } from "../auth/errors.js";
import type { AuthService, SignedIn } from "../auth/service.js";
import { SESSION_LIFETIME_MS } from "../auth/sessions.js";
import type { RequestInfo } from "../auth/trail.js";
import { maskVisitor } from "../demo-access.js";
import type { Member } from "../orgs/access.js";
import type { CompanyClaims, OrganizationService } from "../orgs/service.js";
import { type CompanyRoute, companyRoutes } from "./company-routes.js";
import { anyPassword, avatar, body, email, MAX_AVATAR_CHARS, newPassword, shortText, token } from "./input.js";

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
  changePassword: z.strictObject({ currentPassword: anyPassword, newPassword }),
  stepUp: z.strictObject({ password: anyPassword }),
  acceptInvitation: z.strictObject({ token }),
  joinFromInvitation: z.strictObject({ token, name: shortText, password: newPassword }),
  createCompany: z.strictObject({ name: shortText }),
  avatar: z.strictObject({ avatarUrl: avatar }),
};

/** The largest real request is under 2 KB, except for a profile picture. */
const MAX_BODY_BYTES = 16 * 1024;
const AVATAR_PATH = "/v1/auth/me/avatar";
const MAX_AVATAR_BODY_BYTES = MAX_AVATAR_CHARS + 1024;
const PING_TIMEOUT_MS = 2000;

export interface AppOptions {
  auth: AuthService;
  orgs: OrganizationService;
  audit: AuditService;
  /** Fails when the database cannot be reached. */
  ping: () => Promise<unknown>;
  appOrigin: string;
  clientIp: (c: Context) => string;
}

export function createApp({ auth, orgs, audit, ping, appOrigin, clientIp }: AppOptions) {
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

  const known: MiddlewareHandler<AppEnv> = async (c, next) => {
    const [scheme, accessToken] = (c.req.header("authorization") ?? "").split(" ");
    if (scheme?.toLowerCase() !== "bearer" || !accessToken) throw notSignedIn();
    c.set("claims", await auth.authenticate(accessToken, c.var.info.ip));
    if (c.var.claims.visitorIp) c.set("info", maskVisitor(c.var.info));
    await next();
  };

  /** Outside a company, a demo account may only look, enter its password, and end its own visit. */
  const lookOnly: MiddlewareHandler<AppEnv> = async (c, next) => {
    const { claims, info } = c.var;
    const { method, path } = c.req;
    const allowed = ["/v1/auth/step-up", "/v1/auth/switch-organization", `/v1/auth/sessions/${claims.sessionId}`];
    if (claims.visitorIp && method !== "GET" && !allowed.includes(path)) {
      // The pattern and not the path, which is free text that other visitors would read in the log.
      await auth.deny(claims, info, demoRefusal({ method, path: routePath(c, -1) }));
    }
    await next();
  };
  const signedIn: MiddlewareHandler<AppEnv> = (c, next) => known(c, () => lookOnly(c, next) as Promise<void>);

  /**
   * The only way into a company route. In order: the token must be for this company and the user an
   * active member (404), the member must hold the route's permission (403), a demo account may
   * change nothing (403), and dangerous routes need a fresh password check (403). Only then does
   * the handler run or read the request body.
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
    if (claims.visitorIp && route.method !== "GET" && !route.demo) return auth.deny(claims, info, demoRefusal(at));
    if (route.stepUp && !(await auth.hasSteppedUp(claims, c.req.header("x-step-up-token") ?? ""))) {
      return auth.deny(claims, info, new AccessDenied(403, "step_up_required", "Enter your password again to continue.", {
        reason: "step_up_required", ...at,
      }));
    }
    c.set("company", { ...claims, organizationId });
    c.set("member", member);
    return route.handle(c);
  };

  const https = appOrigin.startsWith("https://");
  const cookie = {
    // Browsers accept the prefix only on a Secure cookie set over https, so nobody can plant one over http.
    name: https ? "__Secure-sentinel_refresh" : "sentinel_refresh",
    options: { httpOnly: true, secure: https, sameSite: "Strict", path: "/v1/auth" },
  } as const;

  function sendTokens(c: Context, { refreshToken, ...visible }: SignedIn) {
    setCookie(c, cookie.name, refreshToken, { ...cookie.options, maxAge: SESSION_LIFETIME_MS / 1000 });
    return c.json(visible);
  }

  // This API returns data, never pages, so a browser may do nothing with an answer but read it.
  app.use(secureHeaders({
    contentSecurityPolicy: { defaultSrc: ["'none'"], baseUri: ["'none'"], formAction: ["'none'"], frameAncestors: ["'none'"] },
    strictTransportSecurity: https && "max-age=63072000; includeSubDomains",
    xFrameOptions: "DENY",
    referrerPolicy: "no-referrer",
    permissionsPolicy: { camera: false, microphone: false, geolocation: false, payment: false },
  }));
  app.use(cors({
    origin: (origin) => (origin === appOrigin ? origin : null), credentials: true, maxAge: 600,
    allowMethods: ["GET", "POST", "PUT", "PATCH", "DELETE"],
    allowHeaders: ["Authorization", "Content-Type", "X-Step-Up-Token"],
    exposeHeaders: ["Retry-After", "X-Request-Id", "Content-Disposition", "X-Event-Count"],
  }));
  const upTo = (maxSize: number) => bodyLimit({
    maxSize, onError: () => { throw new AppError(413, "too_large", "The request is too large."); },
  });
  const [usual, picture] = [upTo(MAX_BODY_BYTES), upTo(MAX_AVATAR_BODY_BYTES)];
  app.use((c, next) => (c.req.method === "PATCH" && c.req.path === AVATAR_PATH ? picture : usual)(c, next));
  app.use(async (c, next) => {
    c.header("Cache-Control", "no-store");
    c.set("info", {
      ip: clientIp(c), userAgent: c.req.header("user-agent")?.slice(0, 500) ?? null, requestId: crypto.randomUUID(),
    });
    c.header("X-Request-Id", c.var.info.requestId);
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

  /** For load balancers. Says only whether the service works, never why not. */
  app.get("/health", async (c) => {
    const ok = await Promise.race([ping().then(() => true, () => false), sleep(PING_TIMEOUT_MS, false, { ref: false })]);
    return c.json({ status: ok ? "ok" : "unavailable" }, ok ? 200 : 503);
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
    .patch("/me/avatar", signedIn, async (c) => {
      const { avatarUrl } = await body(c, schemas.avatar);
      await auth.setAvatar(c.var.claims, avatarUrl, c.var.info);
      return c.json({ avatarUrl });
    })
    .delete("/me/avatar", signedIn, async (c) => {
      await auth.setAvatar(c.var.claims, null, c.var.info);
      return c.body(null, 204);
    })
    .post("/switch-organization", signedIn, async (c) => {
      const { organizationId } = await body(c, schemas.switchOrganization);
      return c.json(await auth.switchOrganization(c.var.claims, organizationId.toLowerCase(), c.var.info));
    })
    .post("/password/change", signedIn, async (c) => {
      await auth.changePassword(c.var.claims, await body(c, schemas.changePassword), c.var.info);
      return c.body(null, 204);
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

  const orgRoutes = new Hono<AppEnv>().use(known);
  orgRoutes.post("/", lookOnly, async (c) =>
    c.json(await orgs.create(c.var.claims, (await body(c, schemas.createCompany)).name, c.var.info), 201));
  for (const route of companyRoutes(orgs, audit)) {
    orgRoutes.on(route.method, `/:orgId${route.path === "/" ? "" : route.path}`, guard(route));
  }

  return app.route("/v1/auth", authRoutes).route("/v1/orgs", orgRoutes);
}
