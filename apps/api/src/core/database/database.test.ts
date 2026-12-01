import { randomUUID } from "node:crypto";

import { Client } from "pg";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { Database } from "./database.ts";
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

describe("Database", () => {
   describe("happy path", () => {
      it("accepts the API's own role, kiseki_app", async () => {
         await expect(open(testDatabase().app).assertSafeRole()).resolves.toBeUndefined();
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
   });

   describe("sad path", () => {
      it("refuses a role that can get around row-level security, naming it", async () => {
         const adminOnTestDatabase = new URL(adminUrl());
         adminOnTestDatabase.pathname = `/${testDatabase().name}`;

         await expect(open(adminOnTestDatabase.toString()).assertSafeRole()).rejects.toThrow(
            /role "postgres" could get around row-level security/,
         );
      });

      it("says Postgres isn't reachable instead of throwing", async () => {
         const nowhere = new URL(testDatabase().app);
         nowhere.port = "1";

         expect(await open(nowhere.toString()).isReachable()).toBe(false);
      });
   });
});
