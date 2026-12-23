import pg from "pg";
import { runMigrations } from "../src/db/migrate.js";

/** Builds a scratch database from the real migrations, as the real owner role. */
export default async function setup() {
  if (!process.env.ADMIN_DATABASE_URL) process.loadEnvFile();
  const { ADMIN_DATABASE_URL, MIGRATION_DATABASE_URL, DATABASE_URL } = process.env;
  if (!ADMIN_DATABASE_URL || !MIGRATION_DATABASE_URL || !DATABASE_URL) {
    throw new Error("Copy .env.example to .env and run npm run db:up first.");
  }
  const scratch = (url: string) => Object.assign(new URL(url), { pathname: "/sentinel_test" }).toString();

  const admin = new pg.Client({ connectionString: ADMIN_DATABASE_URL });
  await admin.connect();
  await admin.query("drop database if exists sentinel_test with (force)");
  await admin.query("create database sentinel_test owner sentinel_owner");
  await admin.end();

  process.env.TEST_OWNER_URL = scratch(MIGRATION_DATABASE_URL);
  process.env.TEST_APP_URL = scratch(DATABASE_URL);
  await runMigrations(process.env.TEST_OWNER_URL);
  await runMigrations(process.env.TEST_OWNER_URL); // A second run must change nothing.
}
