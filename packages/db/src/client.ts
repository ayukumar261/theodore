// Database
import { CamelCasePlugin, Kysely, PostgresDialect } from "kysely";
import { Pool, type PoolConfig } from "pg";
import type { DB } from "./types.js";

export type Database = Kysely<DB>;

/**
 * Creates a Kysely instance backed by its own connection pool. Call
 * `destroy()` on the returned instance to close the pool.
 */
export function createDatabase(config: string | PoolConfig): Database {
  const pool = new Pool(
    typeof config === "string" ? { connectionString: config } : config,
  );

  return new Kysely<DB>({
    dialect: new PostgresDialect({ pool }),
    // Columns are snake_case in Postgres and camelCase in TypeScript.
    plugins: [new CamelCasePlugin()],
  });
}
