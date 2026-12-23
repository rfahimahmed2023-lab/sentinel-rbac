import { serve } from "@hono/node-server";
import { getConnInfo } from "@hono/node-server/conninfo";
import { createAuditService } from "./audit/service.js";
import { createAuthService } from "./auth/service.js";
import { loadConfig } from "./config.js";
import { connect } from "./db/client.js";
import { createApp } from "./http/app.js";
import { clientIp } from "./http/client-ip.js";
import { consoleMailer } from "./mail.js";
import { createOrganizationService } from "./orgs/service.js";

const config = loadConfig();
if (config.NODE_ENV === "production") {
  throw new Error("Connect a real email service in src/server.ts first. The console mailer prints sign-in links.");
}

const { db, close } = await connect(config.DATABASE_URL);
const shared = { db, mailer: consoleMailer, appOrigin: config.APP_ORIGIN };
const app = createApp({
  auth: createAuthService({ ...shared, jwtKey: config.JWT_SECRET }),
  orgs: createOrganizationService(shared),
  audit: createAuditService({ db }),
  appOrigin: config.APP_ORIGIN,
  clientIp: (c) =>
    clientIp(getConnInfo(c).remote.address ?? "0.0.0.0", c.req.header("x-forwarded-for"), config.TRUSTED_PROXIES),
});

const server = serve({ fetch: app.fetch, port: config.PORT }, ({ port }) => console.log(`API on http://localhost:${port}`));
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => server.close(() => void close()));
}
