import { type Context, Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { cors } from "hono/cors";
import { secureHeaders } from "hono/secure-headers";
import { z } from "zod";
import type { AccessClaims } from "../auth/access-token.js";
import { AppError, notFound, notSignedIn } from "../auth/errors.js";
import type { AuthService, RequestInfo, SignedIn } from "../auth/service.js";
import { SESSION_LIFETIME_MS } from "../auth/sessions.js";

export type AppEnv = { Variables: { info: RequestInfo; claims: AccessClaims } };

const email = z.string().trim().toLowerCase().max(254).pipe(z.email());
/**
 * NIST SP 800-63B-4: at least 15 characters when there is no second factor, and no rules about
 * character types. The upper limit bounds the work one request can cause.
 */
const newPassword = z.string().min(15, "Use at least 15 characters").max(128);
const anyPassword = z.string().min(1).max(128);
const token = z.string().min(1).max(128);
const shortText = z.string().trim().min(1).max(100).regex(/^\P{Cc}*$/u, "Control characters are not allowed");

const schemas = {
  register: z.object({ email, name: shortText, password: newPassword, organizationName: shortText }),
  login: z.object({ email, password: anyPassword }),
  verifyEmail: z.object({ token, password: anyPassword }),
  forgot: z.object({ email }),
  reset: z.object({ token, password: newPassword }),
  switchOrganization: z.object({ organizationId: z.uuid() }),
};

async function body<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> {
  const result = schema.safeParse(await c.req.json().catch(() => undefined));
  if (result.success) return result.data;
  const issue = result.error.issues[0]!;
  throw new AppError(400, "invalid_request", [issue.path.join("."), issue.message].filter(Boolean).join(": "));
}

export interface AppOptions {
  auth: AuthService;
  appOrigin: string;
  clientIp: (c: Context) => string;
}

export function createApp({ auth, appOrigin, clientIp }: AppOptions) {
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

  const inCompany: MiddlewareHandler<AppEnv> = async (c, next) => {
    const organizationId = z.uuid().safeParse(c.req.param("orgId"));
    if (!organizationId.success) throw notFound();
    await auth.authorizeCompany(c.var.claims, organizationId.data.toLowerCase(), c.var.info);
    await next();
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
  app.use(cors({ origin: appOrigin, credentials: true, maxAge: 600 }));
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
    .get("/sessions", signedIn, async (c) => c.json({ sessions: await auth.listSessions(c.var.claims) }))
    .delete("/sessions/:id", signedIn, async (c) => {
      const id = z.uuid().safeParse(c.req.param("id"));
      if (!id.success) throw notFound();
      await auth.endSession(c.var.claims, id.data, c.var.info);
      return c.body(null, 204);
    });

  // Every company route goes under here, so none can skip the company check.
  const companyRoutes = new Hono<AppEnv>()
    .use(signedIn)
    .use(inCompany)
    .get("/me/permissions", async (c) => c.json({ permissions: await auth.permissionsOf(c.var.claims) }));

  return app.route("/v1/auth", authRoutes).route("/v1/orgs/:orgId", companyRoutes);
}
