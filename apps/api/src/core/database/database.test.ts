import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { Database, UnsafeDatabaseRoleError } from "./database.ts";
import { adminUrl } from "./testing/test-database-urls.ts";
import { testDatabase } from "./testing/test-database.fixture.ts";

function open(
   url: string,
   onConnectionError: (error: Error) => void = vi.fn<(error: Error) => void>(),
): Database {
   const database = new Database({ url, onConnectionError });
   onTestFinished(() => database.close());
   return database;
}

/** This test file's database, as the admin: a role that can get around row-level security. */
function adminOnTestDatabase(): string {
   const url = new URL(adminUrl());
   url.pathname = `/${testDatabase().name}`;
   return url.toString();
}

/** A URL where no Postgres answers. */
function nowhere(): string {
   const url = new URL(testDatabase().app);
   url.port = "1";
   return url.toString();
}

describe("Database", () => {
   describe("happy path", () => {
      it("accepts the API's own role, kiseki_app", async () => {
         await expect(open(testDatabase().app).assertSafeRole()).resolves.toBeUndefined();
      });

      it("is ready once the role is confirmed and Postgres answers", async () => {
         const database = open(testDatabase().app);
         const onWaiting = vi.fn<(error: unknown) => void>();

         await database.confirmSafeRole({ onWaiting });

         expect(onWaiting).not.toHaveBeenCalled();
         expect(await database.isReady()).toBe(true);
      });

      it("knows when Postgres answers", async () => {
         expect(await open(testDatabase().app).isReachable()).toBe(true);
      });

      it("runs transactions as a user", async () => {
         const asha = randomUUID();

         const userId = await open(testDatabase().app).transactions.runAsUser(
            asha,
            async (session) => session.userId,
         );

         expect(userId).toBe(asha);
      });

      it("reports a broken idle connection instead of crashing the process", async () => {
         const onConnectionError = vi.fn<(error: Error) => void>();
         const database = open(testDatabase().app, onConnectionError);
         await database.isReachable(); // leaves one idle connection in the pool
         const reported = vi.waitFor(() => expect(onConnectionError).toHaveBeenCalled());

         const admin = new Client({ connectionString: adminUrl() });
         await admin.connect();
         await admin.query(
            "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = 'kiseki-api' AND datname = $1",
            [testDatabase().name],
         );
         await admin.end();

         await reported;
         expect(await database.isReachable()).toBe(true); // the pool opened a fresh connection
      });

      it("gives the API's sessions their safety limits and fixed settings", async () => {
         const client = new Client({ connectionString: testDatabase().app });
         await client.connect();
         onTestFinished(() => client.end());

         const { rows } = await client.query<Record<string, string>>(`
            SELECT current_setting('statement_timeout') AS statement,
                   current_setting('idle_in_transaction_session_timeout') AS idle_in_transaction,
                   current_setting('transaction_timeout') AS transaction,
                   current_setting('search_path') AS search_path,
                   current_setting('TimeZone') AS time_zone
         `);

         expect(rows).toEqual([
            {
               statement: "15s",
               idle_in_transaction: "30s",
               transaction: "1min",
               search_path: "public",
               time_zone: "UTC",
            },
         ]);
      });

      it("can be closed more than once", async () => {
         const database = open(testDatabase().app);

         await database.close();

         await expect(database.close()).resolves.toBeUndefined();
      });
   });

   describe("sad path", () => {
      it("refuses a role that can get around row-level security, naming it", async () => {
         const attempt = open(adminOnTestDatabase()).assertSafeRole();

         await expect(attempt).rejects.toThrow(UnsafeDatabaseRoleError);
         await expect(attempt).rejects.toThrow(
            /role "postgres" could get around row-level security/,
         );
      });

      it("stops confirming at once for an unsafe role, without waiting", async () => {
         const onWaiting = vi.fn<(error: unknown) => void>();

         await expect(
            open(adminOnTestDatabase()).confirmSafeRole({ onWaiting, retryMs: 10 }),
         ).rejects.toThrow(UnsafeDatabaseRoleError);
         expect(onWaiting).not.toHaveBeenCalled();
      });

      it("keeps waiting while Postgres doesn't answer, and stops once closed", async () => {
         const database = open(nowhere());
         const onWaiting = vi.fn<(error: unknown) => void>();

         const confirming = database.confirmSafeRole({ onWaiting, retryMs: 10 });
         await vi.waitFor(() => expect(onWaiting.mock.calls.length).toBeGreaterThanOrEqual(2));
         await database.close();

         await expect(confirming).resolves.toBeUndefined();
         expect(await database.isReady()).toBe(false);
      });

      it("doesn't let the API run a function the owner adds without a grant", async () => {
         const { owner, app } = testDatabase();
         const name = `probe_${randomUUID().replaceAll("-", "")}`;
         const ownerClient = new Client({ connectionString: owner });
         await ownerClient.connect();
         await ownerClient.query(
            `CREATE FUNCTION ${name}() RETURNS int LANGUAGE sql AS 'SELECT 1'`,
         );
         onTestFinished(async () => {
            await ownerClient.query(`DROP FUNCTION ${name}()`);
            await ownerClient.end();
         });
         const appClient = new Client({ connectionString: app });
         await appClient.connect();
         onTestFinished(() => appClient.end());

         await expect(appClient.query(`SELECT ${name}()`)).rejects.toThrow(
            `permission denied for function ${name}`,
         );
      });

      it("isn't ready before the role is confirmed, even when Postgres answers", async () => {
         expect(await open(testDatabase().app).isReady()).toBe(false);
      });

      it("says Postgres isn't reachable instead of throwing", async () => {
         expect(await open(nowhere()).isReachable()).toBe(false);
      });
   });
});
