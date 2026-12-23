/** Runs one job and exits, for cron: `npm run job anchor` or `npm run job clean-up`. */
import { createAnchorService } from "./anchor/service.js";
import { loadConfig } from "./config.js";
import { connect } from "./db/client.js";
import { cleanUp } from "./jobs.js";
import { anchorStoreFor } from "./wiring.js";

const name = process.argv[2];
if (name !== "anchor" && name !== "clean-up") {
  console.error("Usage: npm run job anchor|clean-up");
  process.exit(2);
}
const config = loadConfig();
const { db, close } = await connect(config.DATABASE_URL);
try {
  if (name === "clean-up") {
    console.log(await cleanUp(db));
  } else {
    const result = await createAnchorService({ db, store: anchorStoreFor(config), key: config.ANCHOR_SECRET }).anchorAll();
    console.log(result);
    // Lets cron or a monitor raise the alarm.
    if (result.mismatch || result.untrusted || result.unavailable) process.exitCode = 1;
  }
} finally {
  await close();
}
