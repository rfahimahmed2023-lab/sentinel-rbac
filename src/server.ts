import { serve } from "@hono/node-server";
import { getConnInfo } from "@hono/node-server/conninfo";
import { sql } from "drizzle-orm";
import { createAnchorService } from "./anchor/service.js";
import { createAuditService } from "./audit/service.js";
import { createLeakCheck } from "./auth/leaked-passwords.js";
import { createAuthService } from "./auth/service.js";
import { guardsDemo, loadConfig } from "./config.js";
import { createControlPlane } from "./control-plane/routes.js";
import { connect } from "./db/client.js";
import { runMigrations } from "./db/migrate.js";
import { createApp } from "./http/app.js";
import { clientIp } from "./http/client-ip.js";
import { startJobs } from "./jobs.js";
import { createOrganizationService } from "./orgs/service.js";
import { anchorStoreFor, mailerFor } from "./wiring.js";

const config = loadConfig();
if (process.env.MIGRATION_DATABASE_URL) {
  await runMigrations(process.env.MIGRATION_DATABASE_URL);
}
const { db, close } = await connect(config.DATABASE_URL);
const shared = { db, mailer: mailerFor(config), appOrigin: config.APP_ORIGIN, isLeaked: createLeakCheck() };
const anchors = createAnchorService({ db, store: anchorStoreFor(config), key: config.ANCHOR_SECRET });
const auth = createAuthService({ ...shared, jwtKey: config.JWT_SECRET, guardDemo: guardsDemo(config) });
const app = createApp({
  auth,
  controlPlane: createControlPlane({ db, auth }),
  orgs: createOrganizationService(shared),
  audit: createAuditService({ db, anchors }),
  appOrigin: config.APP_ORIGIN,
  clientIp: (c) =>
    clientIp(getConnInfo(c).remote.address ?? "0.0.0.0", c.req.header("x-forwarded-for"), config.TRUSTED_PROXIES),
  ping: () => db.execute(sql`select 1`),
});

const server = serve({
  fetch: app.fetch, port: config.PORT,
  // Drops clients that send a request very slowly to keep a connection busy.
  serverOptions: { headersTimeout: 10_000, requestTimeout: 30_000 },
}, ({ port }) => console.log(`API on http://localhost:${port}`));
const stopJobs = startJobs({ db, anchors, anchorMinutes: config.ANCHOR_INTERVAL_MINUTES });

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    stopJobs();
    server.close(() => void close());
  });
}
