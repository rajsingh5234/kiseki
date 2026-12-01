import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Client, type QueryResultRow } from "pg";
import { describe, expect, it, onTestFinished } from "vitest";

import { runMigrations } from "./run-migrations.ts";
import { emptyTestDatabase } from "./testing/test-database.fixture.ts";

type Migration = { readonly tag: string; readonly sql: string };

const CREATE_NOTES = { tag: "0000_create_notes", sql: "CREATE TABLE notes (id int PRIMARY KEY);" };
const ADD_TEXT = {
   tag: "0001_add_text",
   sql: "ALTER TABLE notes ADD COLUMN text text;\n--> statement-breakpoint\nINSERT INTO notes VALUES (1, 'hi');",
};
const BROKEN = { tag: "0001_broken", sql: "THIS IS NOT SQL;" };

/** A migrations folder like drizzle-kit writes: the SQL files plus the journal listing them in order. */
async function migrationsFolder(migrations: readonly Migration[]): Promise<string> {
   const folder = await mkdtemp(join(tmpdir(), "kiseki-migrations-"));
   onTestFinished(() => rm(folder, { recursive: true, force: true }));
   await mkdir(join(folder, "meta"));
   const entries = migrations.map(({ tag }, index) => ({
      idx: index,
      version: "7",
      when: 1_764_547_200_000 + index,
      tag,
      breakpoints: true,
   }));
   await writeFile(
      join(folder, "meta", "_journal.json"),
      JSON.stringify({ version: "7", dialect: "postgresql", entries }),
   );
   await Promise.all(migrations.map(({ tag, sql }) => writeFile(join(folder, `${tag}.sql`), sql)));
   return folder;
}

async function query<Row extends QueryResultRow>(url: string, sql: string): Promise<Row[]> {
   const client = new Client({ connectionString: url });
   await client.connect();
   try {
      return (await client.query<Row>(sql)).rows;
   } finally {
      await client.end();
   }
}

async function appliedCount(url: string): Promise<number> {
   const [row] = await query<{ count: number }>(
      url,
      "SELECT count(*)::int AS count FROM drizzle.__drizzle_migrations",
   );
   return row?.count ?? 0;
}

async function tableExists(url: string, table: string): Promise<boolean> {
   const [row] = await query<{ exists: boolean }>(
      url,
      `SELECT to_regclass('public.${table}') IS NOT NULL AS exists`,
   );
   return row?.exists ?? false;
}

/** True when nobody holds the migration lock: another session can take it (and gives it back). */
async function lockIsFree(url: string): Promise<boolean> {
   const [row] = await query<{ free: boolean }>(
      url,
      "SELECT pg_try_advisory_lock(4182731906) AS free, pg_advisory_unlock(4182731906)",
   );
   return row?.free ?? false;
}

describe("runMigrations", () => {
   describe("happy path", () => {
      it("applies every pending migration in order and records each one", async () => {
         const { owner } = await emptyTestDatabase();

         await runMigrations({
            url: owner,
            migrationsFolder: await migrationsFolder([CREATE_NOTES, ADD_TEXT]),
         });

         expect(await query(owner, "SELECT id, text FROM notes")).toEqual([{ id: 1, text: "hi" }]);
         expect(await appliedCount(owner)).toBe(2);
      });

      it("applies only the new migrations on a later run", async () => {
         const { owner } = await emptyTestDatabase();
         await runMigrations({
            url: owner,
            migrationsFolder: await migrationsFolder([CREATE_NOTES]),
         });

         // Running 0000 again would fail ("notes" already exists), so success proves it was skipped.
         await runMigrations({
            url: owner,
            migrationsFolder: await migrationsFolder([CREATE_NOTES, ADD_TEXT]),
         });

         expect(await appliedCount(owner)).toBe(2);
      });

      it("does nothing when every migration is already applied", async () => {
         const { owner } = await emptyTestDatabase();
         const folder = await migrationsFolder([CREATE_NOTES]);
         await runMigrations({ url: owner, migrationsFolder: folder });

         await runMigrations({ url: owner, migrationsFolder: folder });

         expect(await appliedCount(owner)).toBe(1);
      });

      it("applies each migration once when two runs start together", async () => {
         const { owner } = await emptyTestDatabase();
         const folder = await migrationsFolder([CREATE_NOTES, ADD_TEXT]);

         await Promise.all([
            runMigrations({ url: owner, migrationsFolder: folder }),
            runMigrations({ url: owner, migrationsFolder: folder }),
         ]);

         expect(await appliedCount(owner)).toBe(2);
      });

      it("releases its lock and closes its connection when done", async () => {
         const { owner } = await emptyTestDatabase();

         await runMigrations({
            url: owner,
            migrationsFolder: await migrationsFolder([CREATE_NOTES]),
         });

         expect(await lockIsFree(owner)).toBe(true);
         expect(
            await query(
               owner,
               "SELECT pid FROM pg_stat_activity WHERE application_name = 'kiseki-migrate'",
            ),
         ).toEqual([]);
      });
   });

   describe("sad path", () => {
      it("keeps nothing from a run when one of its migrations fails", async () => {
         const { owner } = await emptyTestDatabase();

         const run = runMigrations({
            url: owner,
            migrationsFolder: await migrationsFolder([CREATE_NOTES, BROKEN]),
         });

         // Drizzle names the failing statement; Postgres's own error is its cause.
         await expect(run).rejects.toThrow(/Failed query: THIS IS NOT SQL/);
         await expect(run).rejects.toHaveProperty(
            "cause.message",
            expect.stringContaining("syntax error"),
         );

         expect(await tableExists(owner, "notes")).toBe(false);
         expect(await appliedCount(owner)).toBe(0);
         expect(await lockIsFree(owner)).toBe(true);
      });

      it("rejects a folder without a journal, and still releases its lock", async () => {
         const { owner } = await emptyTestDatabase();

         await expect(
            runMigrations({
               url: owner,
               migrationsFolder: join(tmpdir(), "kiseki-no-such-folder"),
            }),
         ).rejects.toThrow(/_journal\.json/);

         expect(await lockIsFree(owner)).toBe(true);
      });

      it("gives up instead of queuing when a table stays busy, keeping nothing", async () => {
         const { owner } = await emptyTestDatabase();
         await runMigrations({
            url: owner,
            migrationsFolder: await migrationsFolder([CREATE_NOTES]),
         });
         // Another session reads "notes" in a transaction it keeps open, so ALTER TABLE has to wait.
         const reader = new Client({ connectionString: owner });
         await reader.connect();
         onTestFinished(() => reader.end());
         await reader.query("BEGIN; SELECT * FROM notes;");

         const run = runMigrations({
            url: owner,
            migrationsFolder: await migrationsFolder([CREATE_NOTES, ADD_TEXT]),
            lockTimeoutMs: 300,
         });

         await expect(run).rejects.toHaveProperty(
            "cause.message",
            expect.stringContaining("lock timeout"),
         );
         await reader.query("COMMIT");
         expect(await appliedCount(owner)).toBe(1);
         expect(await lockIsFree(owner)).toBe(true);
      });

      it("rejects a wrong password", async () => {
         const { owner } = await emptyTestDatabase();
         const wrong = new URL(owner);
         wrong.password = "wrong-password";

         await expect(
            runMigrations({
               url: wrong.toString(),
               migrationsFolder: await migrationsFolder([CREATE_NOTES]),
            }),
         ).rejects.toThrow(/password authentication failed/);
      });
   });
});
