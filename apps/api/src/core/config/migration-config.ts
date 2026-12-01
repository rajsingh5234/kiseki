import { z } from "zod";

import { type Env, parseEnv } from "./parse-env.ts";
import { postgresUrl } from "./postgres-url.ts";

const migrationConfigSchema = z
   .object({
      DATABASE_MIGRATION_URL: postgresUrl,
   })
   .transform((vars) => ({
      migrationUrl: vars.DATABASE_MIGRATION_URL,
   }));

export type MigrationConfig = Readonly<z.infer<typeof migrationConfigSchema>>;

/**
 * The migrate script's settings: only the owner's connection (decision 021), which the API never receives.
 * @throws {ConfigError} listing every invalid variable at once.
 */
export function loadMigrationConfig(env: Env): MigrationConfig {
   return parseEnv(migrationConfigSchema, env);
}
