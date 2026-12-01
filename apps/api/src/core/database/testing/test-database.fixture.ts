import { randomBytes } from "node:crypto";

import { Client, escapeIdentifier } from "pg";
import { inject, onTestFinished } from "vitest";

import {
   adminUrl,
   type TestDatabaseUrls,
   testDatabaseUrls,
   workerDatabaseName,
} from "./test-database-urls.ts";

/** One test database: its name and its connections. */
export type TestDatabase = TestDatabaseUrls & {
   /** The database's name, e.g. `kiseki_test_mx4doa2s_750a0b_w2`. */
   readonly name: string;
};

/**
 * The database for the test file calling it: its Vitest worker's copy of this run's template
 * (global-setup.ts), with every migration applied. No other file uses it at the same time, but files
 * that run one after another on the same worker share it, so each test creates its own data (e.g. a new
 * user) instead of expecting an empty database.
 * Use `app` (kiseki_app) for the code under test, so grants and row-level security apply; `owner` only to
 * prepare what a test needs.
 * @throws outside a Vitest run (no worker number), or if the global setup didn't run.
 */
export function testDatabase(): TestDatabase {
   // Vitest gives each worker a number from 1 to the worker count; no two files running at once share one.
   const worker = Number(process.env.VITEST_POOL_ID);
   if (!Number.isInteger(worker) || worker < 1) {
      throw new Error("testDatabase() works only inside a Vitest run (VITEST_POOL_ID is missing).");
   }
   const name = workerDatabaseName(inject("testDatabaseRun"), worker);
   return { name, ...testDatabaseUrls(name) };
}

/**
 * A brand-new, empty database owned by kiseki_owner, with no migrations applied: for tests about
 * migrating itself. Dropped when the test finishes. Its name starts with this file's database name,
 * so the run's teardown also drops it if a crash skips the test's own clean-up.
 */
export async function emptyTestDatabase(): Promise<TestDatabase> {
   const name = `${testDatabase().name}_e${randomBytes(3).toString("hex")}`;
   await asAdmin((admin) =>
      admin.query(`CREATE DATABASE ${escapeIdentifier(name)} OWNER kiseki_owner`),
   );
   onTestFinished(() =>
      asAdmin((admin) =>
         admin.query(`DROP DATABASE IF EXISTS ${escapeIdentifier(name)} WITH (FORCE)`),
      ),
   );
   return { name, ...testDatabaseUrls(name) };
}

async function asAdmin(work: (admin: Client) => Promise<unknown>): Promise<void> {
   const admin = new Client({ connectionString: adminUrl() });
   await admin.connect();
   try {
      await work(admin);
   } finally {
      await admin.end();
   }
}
