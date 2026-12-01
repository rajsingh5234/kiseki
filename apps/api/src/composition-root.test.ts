import type { FastifyInstance } from "fastify";
import { describe, expect, it, onTestFinished, vi } from "vitest";

import { testConfig } from "#core/config/app-config.fixture.ts";
import { Database } from "#core/database/database.ts";
import { testDatabase } from "#core/database/testing/test-database.fixture.ts";

import { buildApp } from "./app.ts";
import { composeModules } from "./composition-root.ts";

/** The real app, wired as the server wires it, on `databaseUrl` (this test file's database by default). */
function setup(databaseUrl: string = testDatabase().app): {
   readonly app: FastifyInstance;
   readonly database: Database;
} {
   const database = new Database({
      url: databaseUrl,
      onConnectionError: vi.fn<(error: Error) => void>(),
   });
   const app = buildApp(testConfig(), composeModules({ database }));
   onTestFinished(async () => {
      await app.close();
      await database.close();
   });
   return { app, database };
}

describe("composeModules", () => {
   describe("happy path", () => {
      it("serves /health/live in the real app", async () => {
         const { app } = setup();

         const response = await app.inject({ url: "/health/live" });

         expect(response.statusCode).toBe(200);
         expect(response.json()).toEqual({ status: "ok" });
      });

      it("serves /health/ready once the database role is confirmed", async () => {
         const { app, database } = setup();
         await database.confirmSafeRole({ onWaiting: vi.fn<(error: unknown) => void>() });

         const response = await app.inject({ url: "/health/ready" });

         expect(response.statusCode).toBe(200);
         expect(response.json()).toEqual({ status: "ok" });
      });
   });

   describe("sad path", () => {
      it.each(["/health/nope", "/live", "/health"])("answers 404 for %s", async (url) => {
         const { app } = setup();

         const response = await app.inject({ url });

         expect(response.statusCode).toBe(404);
      });

      it("reports not ready until the database role is confirmed", async () => {
         const { app } = setup();

         const response = await app.inject({ url: "/health/ready" });

         expect(response.statusCode).toBe(503);
         expect(response.json()).toEqual({ status: "unavailable" });
      });

      it("reports not ready while the database can't be reached", async () => {
         const nowhere = new URL(testDatabase().app);
         nowhere.port = "1";
         const { app } = setup(nowhere.toString());

         const response = await app.inject({ url: "/health/ready" });

         expect(response.statusCode).toBe(503);
      });
   });
});
