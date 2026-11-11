// The application owns the `public` schema of the target database.
// `search_path=public` scopes Atlas to that schema.

locals {
  // Desired state.
  schema = "file://schema.sql"

  migrations = "file://migrations"

  // Throwaway Postgres container Atlas uses to compute and verify diffs.
  dev = "docker://postgres/18/dev?search_path=public"
}

env "local" {
  // Matches the `postgres` service in the root docker-compose.yml.
  url = "postgres://postgres:postgres@127.0.0.1:5432/postgres?search_path=public&sslmode=disable"
  src = local.schema
  dev = local.dev

  migration {
    dir = local.migrations
  }
}

env "deploy" {
  // Must include `search_path=public`.
  url = getenv("DATABASE_URL")
  src = local.schema
  dev = local.dev

  migration {
    dir = local.migrations
  }
}
