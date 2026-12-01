import { randomUUID } from "node:crypto";

import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Client, Pool } from "pg";
import { describe, expect, it, onTestFinished } from "vitest";

import { DbSession } from "./db-session.ts";
import { emptyTestDatabase } from "./testing/test-database.fixture.ts";
import { TransactionRunner } from "./transaction-runner.ts";

/**
 * A fresh database with one table protected like real ones will be (decisions 019 and 021): row-level
 * security on, forced, and a policy that shows each user only their own rows.
 */
async function databaseWithNotes(): Promise<{
   readonly runner: TransactionRunner;
   readonly pool: Pool;
}> {
   const { owner, app } = await emptyTestDatabase();
   const setup = new Client({ connectionString: owner });
   await setup.connect();
   await setup.query(`
      CREATE TABLE notes (user_id uuid NOT NULL, text text NOT NULL);
      ALTER TABLE notes ENABLE ROW LEVEL SECURITY;
      ALTER TABLE notes FORCE ROW LEVEL SECURITY;
      CREATE POLICY own_notes ON notes
         USING (user_id = nullif(current_setting('app.user_id', true), '')::uuid)
         WITH CHECK (user_id = nullif(current_setting('app.user_id', true), '')::uuid);
      GRANT SELECT, INSERT ON notes TO kiseki_app;
   `);
   await setup.end();

   // One connection only, so every transaction in a test reuses it: that's what proves nothing leaks.
   const pool = new Pool({ connectionString: app, max: 1 });
   onTestFinished(() => pool.end());
   return { runner: new TransactionRunner(drizzle({ client: pool })), pool };
}

function addNote(session: DbSession, userId: string, text: string): Promise<unknown> {
   return DbSession.drizzleOf(session).execute(
      sql`INSERT INTO notes (user_id, text) VALUES (${userId}, ${text})`,
   );
}

async function notesSeenBy(runner: TransactionRunner, userId: string): Promise<string[]> {
   return runner.runAsUser(userId, async (session) => {
      const { rows } = await DbSession.drizzleOf(session).execute<{ text: string }>(
         sql`SELECT text FROM notes ORDER BY text`,
      );
      return rows.map(({ text }) => text);
   });
}

describe("TransactionRunner.runAsUser", () => {
   describe("happy path", () => {
      it("shows each user only their own rows", async () => {
         const { runner } = await databaseWithNotes();
         const asha = randomUUID();
         const ravi = randomUUID();
         await runner.runAsUser(asha, (session) => addNote(session, asha, "asha's note"));
         await runner.runAsUser(ravi, (session) => addNote(session, ravi, "ravi's note"));

         expect(await notesSeenBy(runner, asha)).toEqual(["asha's note"]);
         expect(await notesSeenBy(runner, ravi)).toEqual(["ravi's note"]);
      });

      it("hands work a session for that user, and returns what work returns", async () => {
         const { runner } = await databaseWithNotes();
         const asha = randomUUID();

         const result = await runner.runAsUser(asha, async (session) => session.userId);

         expect(result).toBe(asha);
      });

      it("never carries the user into later queries on the same connection", async () => {
         const { runner, pool } = await databaseWithNotes();
         const asha = randomUUID();
         await runner.runAsUser(asha, (session) => addNote(session, asha, "asha's note"));

         const { rows } = await pool.query<{ user: string | null }>(
            "SELECT current_setting('app.user_id', true) AS user",
         );

         expect(rows[0]?.user ?? "").toBe("");
      });

      it("shows nothing to a query made without a user", async () => {
         const { runner, pool } = await databaseWithNotes();
         const asha = randomUUID();
         await runner.runAsUser(asha, (session) => addNote(session, asha, "asha's note"));

         const { rows } = await pool.query("SELECT * FROM notes");

         expect(rows).toEqual([]);
      });
   });

   describe("sad path", () => {
      it("keeps nothing when work throws, and passes the error on", async () => {
         const { runner } = await databaseWithNotes();
         const asha = randomUUID();
         const failure = new Error("something went wrong after the insert");

         await expect(
            runner.runAsUser(asha, async (session) => {
               await addNote(session, asha, "half-done");
               throw failure;
            }),
         ).rejects.toBe(failure);

         expect(await notesSeenBy(runner, asha)).toEqual([]);
      });

      it("refuses to add a row for another user", async () => {
         const { runner } = await databaseWithNotes();
         const asha = randomUUID();
         const ravi = randomUUID();

         const attempt = runner.runAsUser(asha, (session) => addNote(session, ravi, "sneaky"));

         await expect(attempt).rejects.toHaveProperty(
            "cause.message",
            expect.stringContaining("violates row-level security policy"),
         );
         expect(await notesSeenBy(runner, ravi)).toEqual([]);
      });

      it.each(["", "asha", "1234", "not-a-uuid-at-all-0000-000000000000"])(
         "rejects the user ID %j before touching the database",
         async (userId) => {
            const { runner } = await databaseWithNotes();

            await expect(runner.runAsUser(userId, async () => "ran")).rejects.toThrow(
               "runAsUser needs the user's UUID.",
            );
         },
      );
   });
});
