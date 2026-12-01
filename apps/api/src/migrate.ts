// Entry point for `pnpm db:migrate`: brings the database's structure up to date (decision 019).
// Connects as kiseki_owner (DATABASE_MIGRATION_URL), never as the API's role.
import { join } from "node:path";

import { loadMigrationConfig, type MigrationConfig } from "#core/config/migration-config.ts";
import { ConfigError } from "#core/config/parse-env.ts";
import { runMigrations } from "#core/database/run-migrations.ts";

const MIGRATIONS_FOLDER = join(import.meta.dirname, "core", "database", "migrations");

function readConfig(): MigrationConfig | undefined {
   try {
      return loadMigrationConfig(process.env);
   } catch (error) {
      if (error instanceof ConfigError) {
         console.error(error.message);
         return undefined;
      }
      throw error;
   }
}

const config = readConfig();

if (config === undefined) {
   process.exitCode = 1;
} else {
   const started = performance.now();
   try {
      await runMigrations({ url: config.migrationUrl, migrationsFolder: MIGRATIONS_FOLDER });
      console.log(`Migrations are up to date (${Math.round(performance.now() - started)} ms).`);
   } catch (error) {
      // Postgres errors name the failing statement; they never include the connection URL.
      console.error("Migration failed; nothing from this run was kept.");
      console.error(error);
      process.exitCode = 1;
   }
}
