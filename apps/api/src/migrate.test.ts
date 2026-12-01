import { spawn } from "node:child_process";
import { join } from "node:path";

import { Client } from "pg";
import { describe, expect, it } from "vitest";

import { emptyTestDatabase } from "#core/database/testing/test-database.fixture.ts";

const MIGRATE_FILE = join(import.meta.dirname, "migrate.ts");

/** Runs `pnpm db:migrate`'s entry point as a real process, with only the given environment. */
async function runMigrate(
   env: Record<string, string>,
): Promise<{ code: number | null; output: string }> {
   const child = spawn(process.execPath, [MIGRATE_FILE], { env });
   let output = "";
   child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
   child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
   const code = await new Promise<number | null>((resolve) => {
      child.once("exit", (exitCode) => resolve(exitCode));
   });
   return { code, output };
}

async function historyTableExists(url: string): Promise<boolean> {
   const client = new Client({ connectionString: url });
   await client.connect();
   try {
      const { rows } = await client.query<{ exists: boolean }>(
         "SELECT to_regclass('drizzle.__drizzle_migrations') IS NOT NULL AS exists",
      );
      return rows[0]?.exists ?? false;
   } finally {
      await client.end();
   }
}

describe("migrate", { timeout: 15_000 }, () => {
   describe("happy path", () => {
      it("brings a database up to date and exits with 0", async () => {
         const { owner } = await emptyTestDatabase();

         const { code, output } = await runMigrate({ DATABASE_MIGRATION_URL: owner });

         expect(code).toBe(0);
         expect(output).toMatch(/^Migrations are up to date \(\d+ ms\)\.\n$/);
         expect(await historyTableExists(owner)).toBe(true);
      });
   });

   describe("sad path", () => {
      it("exits with 1 and a readable message when the URL is missing", async () => {
         const { code, output } = await runMigrate({});

         expect(code).toBe(1);
         expect(output).toBe("Invalid environment:\n- DATABASE_MIGRATION_URL: is required\n");
      });

      it("exits with 1 when the database refuses the connection, without showing the password", async () => {
         const { owner } = await emptyTestDatabase();
         const wrong = new URL(owner);
         wrong.password = "wrong-secret-password";

         const { code, output } = await runMigrate({ DATABASE_MIGRATION_URL: wrong.toString() });

         expect(code).toBe(1);
         expect(output).toContain("Migration failed; nothing from this run was kept.");
         expect(output).toContain('password authentication failed for user "kiseki_owner"');
         expect(output).not.toContain("wrong-secret-password");
      });
   });
});
