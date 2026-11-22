// Database
import { CamelCasePlugin, Kysely, PostgresDialect } from "kysely";
import { Pool, type PoolConfig } from "pg";
import type { DB } from "./types.js";

export type Database = Kysely<DB>;

/**
 * createDatabase prepares a PostgreSQL connection pool without connecting.
 *
 * Atlas owns the schema in schema.sql. After a migration, run
 * `pnpm --filter @repo/db codegen` to regenerate types.ts from the database.
 * The CamelCasePlugin maps columns such as inactive_at to inactiveAt.
 *
 * @param config - A connection URL, or complete pg pool settings.
 * @returns A Kysely instance with its own pool; call destroy() to close it.
 */
export function createDatabase(config: string | PoolConfig): Database {
  const pool = new Pool(
    typeof config === "string" ? { connectionString: config } : config,
  );

  return new Kysely<DB>({
    dialect: new PostgresDialect({ pool }),
    plugins: [new CamelCasePlugin()],
  });
}
