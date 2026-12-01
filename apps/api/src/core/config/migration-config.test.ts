import { describe, expect, it } from "vitest";

import { loadMigrationConfig } from "./migration-config.ts";
import { ConfigError } from "./parse-env.ts";

const MIGRATION_URL = "postgres://kiseki_owner:secret-password@127.0.0.1:5432/kiseki";

function messageFor(env: Record<string, string | undefined>): string {
   try {
      loadMigrationConfig(env);
   } catch (error) {
      if (error instanceof ConfigError) return error.message;
      throw error;
   }
   throw new Error("Expected loadMigrationConfig to throw a ConfigError");
}

describe("loadMigrationConfig", () => {
   describe("happy path", () => {
      it("reads the owner's connection URL", () => {
         expect(loadMigrationConfig({ DATABASE_MIGRATION_URL: MIGRATION_URL })).toEqual({
            migrationUrl: MIGRATION_URL,
         });
      });

      it("ignores the API's settings: it needs only the migration URL", () => {
         const config = loadMigrationConfig({
            DATABASE_MIGRATION_URL: MIGRATION_URL,
            DATABASE_URL: "postgres://kiseki_app@127.0.0.1/kiseki",
            NODE_ENV: "production",
         });

         expect(config).toEqual({ migrationUrl: MIGRATION_URL });
      });

      it("returns a frozen config", () => {
         expect(
            Object.isFrozen(loadMigrationConfig({ DATABASE_MIGRATION_URL: MIGRATION_URL })),
         ).toBe(true);
      });
   });

   describe("sad path", () => {
      it.each([undefined, "", "  "])("rejects a missing DATABASE_MIGRATION_URL (%j)", (url) => {
         expect(messageFor({ DATABASE_MIGRATION_URL: url })).toBe(
            "Invalid environment:\n- DATABASE_MIGRATION_URL: is required",
         );
      });

      it("rejects a URL that isn't Postgres", () => {
         expect(
            messageFor({ DATABASE_MIGRATION_URL: "mysql://kiseki_owner@127.0.0.1/kiseki" }),
         ).toBe(
            "Invalid environment:\n- DATABASE_MIGRATION_URL: must be a postgres:// or postgresql:// URL",
         );
      });

      it("never repeats the owner's password in the error", () => {
         expect(
            messageFor({
               DATABASE_MIGRATION_URL: "mysql://kiseki_owner:secret-password@127.0.0.1/k",
            }),
         ).not.toContain("secret-password");
      });
   });
});
