import { Client } from "pg";
import { describe, expect, it } from "vitest";

import { emptyTestDatabase, testDatabase } from "./testing/test-database.fixture.ts";

/**
 * Tables of shared content that every user reads (track templates, topics): no row-level security,
 * read-only for the app through their grants (decision 021). Add a table here only on purpose.
 */
const SHARED_CONTENT_TABLES: readonly string[] = [];

/**
 * Everything in the "public" schema that could let one user reach another user's rows, as readable
 * problems. Runs on the migrated database, so a new table without its protection fails CI.
 */
async function protectionProblems(url: string): Promise<string[]> {
   const client = new Client({ connectionString: url });
   await client.connect();
   try {
      const { rows } = await client.query<{ problem: string }>(
         `
         SELECT format('table %s: row-level security must be enabled and forced', c.relname) AS problem
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')
           AND NOT (c.relname = ANY ($1::text[]))
           AND NOT (c.relrowsecurity AND c.relforcerowsecurity)
         UNION ALL
         SELECT format('table %s: row-level security is on but no policy lets anyone in', c.relname)
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND c.relrowsecurity
           AND NOT EXISTS (SELECT FROM pg_policy p WHERE p.polrelid = c.oid)
         UNION ALL
         SELECT format('view %s: runs as its owner, so it skips row-level security; add WITH (security_invoker = true)', c.relname)
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public' AND c.relkind = 'v'
           AND NOT coalesce('security_invoker=true' = ANY (c.reloptions), false)
         UNION ALL
         SELECT format('materialized view %s: always skips row-level security', c.relname)
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public' AND c.relkind = 'm'
         UNION ALL
         SELECT format('function %s: SECURITY DEFINER runs with its owner''s rights', p.proname)
         FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'public' AND p.prosecdef
         `,
         [SHARED_CONTENT_TABLES],
      );
      // Sorted here, not in SQL: Postgres orders text by language rules, which differ between machines.
      return rows.map(({ problem }) => problem).toSorted();
   } finally {
      await client.end();
   }
}

describe("table protection", () => {
   describe("happy path", () => {
      it("protects every table, view and function the migrations create", async () => {
         expect(await protectionProblems(testDatabase().owner)).toEqual([]);
      });
   });

   describe("sad path", () => {
      it("reports each way a user's rows could be reached without row-level security", async () => {
         const { owner } = await emptyTestDatabase();
         const setup = new Client({ connectionString: owner });
         await setup.connect();
         await setup.query(`
            CREATE TABLE open_notes (user_id uuid);
            CREATE TABLE half_locked (user_id uuid);
            ALTER TABLE half_locked ENABLE ROW LEVEL SECURITY;
            CREATE TABLE no_policy (user_id uuid);
            ALTER TABLE no_policy ENABLE ROW LEVEL SECURITY;
            ALTER TABLE no_policy FORCE ROW LEVEL SECURITY;
            CREATE VIEW owner_view AS SELECT * FROM open_notes;
            CREATE VIEW invoker_view WITH (security_invoker = true) AS SELECT * FROM open_notes;
            CREATE MATERIALIZED VIEW snapshot AS SELECT * FROM open_notes;
            CREATE FUNCTION powerful() RETURNS int LANGUAGE sql SECURITY DEFINER AS 'SELECT 1';
         `);
         await setup.end();

         expect(await protectionProblems(owner)).toEqual([
            "function powerful: SECURITY DEFINER runs with its owner's rights",
            "materialized view snapshot: always skips row-level security",
            "table half_locked: row-level security is on but no policy lets anyone in",
            "table half_locked: row-level security must be enabled and forced",
            "table no_policy: row-level security is on but no policy lets anyone in",
            "table open_notes: row-level security must be enabled and forced",
            "view owner_view: runs as its owner, so it skips row-level security; add WITH (security_invoker = true)",
         ]);
      });
   });
});
