// Vitest global setup (decision 019): runs once per `pnpm test`, before any test file.
// Creates this run's databases on the test Postgres (local Docker, or CI's throwaway one), as its admin:
//   1. a template, with the access rules and every migration applied (as kiseki_owner, like a deploy);
//   2. one copy per Vitest worker, so test files running at the same time never share a database.
// Returns the teardown, which drops them all. A crashed run's leftovers are dropped by a later run.
import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { Client, escapeIdentifier } from "pg";
import type { TestProject } from "vitest/node";

import { runMigrations } from "#core/database/run-migrations.ts";

import {
   adminUrl,
   templateName,
   testDatabaseUrls,
   workerDatabaseName,
} from "./test-database-urls.ts";

declare module "vitest" {
   export interface ProvidedContext {
      /** This run's name; test databases are named after it (test-database-urls.ts). */
      testDatabaseRun: string;
   }
}

const RUN_PREFIX = "kiseki_test_";
/** Runs older than this are assumed dead (a crash or Ctrl+C skips the teardown) and swept. */
const LEFTOVER_AGE_MS = 60 * 60 * 1000;
const DATABASE_ACCESS_SQL = join(import.meta.dirname, "..", "setup", "database-access.sql");
const MIGRATIONS_FOLDER = join(import.meta.dirname, "..", "migrations");

export default async function setup(project: TestProject): Promise<() => Promise<void>> {
   const run = `${RUN_PREFIX}${Date.now().toString(36)}_${randomBytes(3).toString("hex")}`;
   const workers = project.globalConfig.maxWorkers;
   const accessRules = await readFile(DATABASE_ACCESS_SQL, "utf8");

   const admin = await connectAsAdmin();
   try {
      await assertRolesExist(admin);
      await dropLeftovers(admin);

      // 1. The template: access rules, then migrations, exactly as on a real database.
      const template = templateName(run);
      await admin.query(`CREATE DATABASE ${escapeIdentifier(template)} OWNER kiseki_owner`);
      await applyAccessRules(template, accessRules);
      await runMigrations({
         url: testDatabaseUrls(template).owner,
         migrationsFolder: MIGRATIONS_FOLDER,
      });

      // 2. The copies. FILE_COPY copies the files directly: much faster than the default for small databases.
      // A copy keeps what's inside the template but not who may connect, so the rules are applied again.
      const copies = Array.from({ length: workers }, (_, index) =>
         workerDatabaseName(run, index + 1),
      );
      for (const name of copies) {
         // One after another on purpose: one connection runs one query at a time (pg 9 forbids overlapping),
         // and CREATE DATABASE can't be grouped into a single statement or transaction.
         // oxlint-disable-next-line no-await-in-loop
         await admin.query(
            `CREATE DATABASE ${escapeIdentifier(name)} TEMPLATE ${escapeIdentifier(template)} OWNER kiseki_owner STRATEGY FILE_COPY`,
         );
      }
      // Each copy gets its own connection here, so these run at the same time.
      await Promise.all(copies.map((name) => applyAccessRules(name, accessRules)));
   } finally {
      await admin.end();
   }

   project.provide("testDatabaseRun", run);

   return async function teardown(): Promise<void> {
      const client = await connectAsAdmin();
      try {
         await dropDatabases(client, await databasesStartingWith(client, `${run}_`));
      } finally {
         await client.end();
      }
   };
}

async function connectAsAdmin(): Promise<Client> {
   const url = new URL(adminUrl());
   const client = new Client({
      connectionString: url.toString(),
      application_name: "kiseki-tests",
   });
   try {
      await client.connect();
   } catch (error) {
      // Names the server, never the password.
      throw new Error(
         `Can't reach the test Postgres at ${url.hostname}:${url.port || "5432"}. Start it with "pnpm db:up".`,
         { cause: error },
      );
   }
   return client;
}

async function assertRolesExist(admin: Client): Promise<void> {
   const { rows } = await admin.query<{ count: number }>(
      "SELECT count(*)::int AS count FROM pg_roles WHERE rolname IN ('kiseki_owner', 'kiseki_app')",
   );
   if (rows[0]?.count !== 2) {
      throw new Error(
         `The test Postgres has no kiseki_owner and kiseki_app roles. Recreate it with "pnpm db:reset".`,
      );
   }
}

async function applyAccessRules(database: string, accessRules: string): Promise<void> {
   const url = new URL(adminUrl());
   url.pathname = `/${database}`;
   const client = new Client({
      connectionString: url.toString(),
      application_name: "kiseki-tests",
   });
   await client.connect();
   try {
      await client.query(accessRules);
   } finally {
      await client.end();
   }
}

/** Drops test databases left by runs older than LEFTOVER_AGE_MS; a newer run may still be in progress. */
async function dropLeftovers(admin: Client): Promise<void> {
   const testDatabases = await databasesStartingWith(admin, RUN_PREFIX);
   await dropDatabases(
      admin,
      testDatabases.filter((name) => Date.now() - startedAt(name) > LEFTOVER_AGE_MS),
   );
}

/** When a test database's run started, from the time written into its name. */
function startedAt(database: string): number {
   const time = database.slice(RUN_PREFIX.length).split("_")[0] ?? "";
   return Number.parseInt(time, 36);
}

async function databasesStartingWith(admin: Client, prefix: string): Promise<string[]> {
   const { rows } = await admin.query<{ datname: string }>(
      "SELECT datname FROM pg_database WHERE starts_with(datname, $1)",
      [prefix],
   );
   return rows.map(({ datname }) => datname);
}

async function dropDatabases(admin: Client, names: readonly string[]): Promise<void> {
   for (const name of names) {
      // One after another: one connection runs one query at a time, and DROP DATABASE can't be grouped.
      // FORCE ends any connection still open, e.g. from a test that crashed mid-way.
      // oxlint-disable-next-line no-await-in-loop
      await admin.query(`DROP DATABASE IF EXISTS ${escapeIdentifier(name)} WITH (FORCE)`);
   }
}
