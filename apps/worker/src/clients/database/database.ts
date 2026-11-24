// Database
import { createDatabase } from "@repo/db";

/**
 * createDatabaseClient prepares the worker's PostgreSQL pool without connecting.
 *
 * DATABASE_URL overrides the local Docker Compose database, which development
 * and tests use by default.
 *
 * @returns A Kysely instance; call destroy() to close its connections.
 */
export function createDatabaseClient() {
  return createDatabase(
    process.env.DATABASE_URL ??
      "postgres://postgres:postgres@127.0.0.1:5432/postgres",
  );
}
