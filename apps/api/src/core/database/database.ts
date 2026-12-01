import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

import { TransactionRunner } from "./transaction-runner.ts";

/** Waiting longer than this for a free connection fails the request instead of hanging it. */
const CONNECT_TIMEOUT_MS = 5_000;

export type DatabaseOptions = {
   /** The API's connection URL, as `kiseki_app` (decision 021). */
   readonly url: string;
   /** Called when a connection that was waiting in the pool breaks, e.g. while Postgres restarts. */
   readonly onConnectionError: (error: Error) => void;
};

/**
 * The API's connection to Postgres: a pool of connections, shared by every request. One per process,
 * created at startup and closed on shutdown.
 */
export class Database {
   /** Where services start their transactions (`runAsUser`). */
   readonly transactions: TransactionRunner;
   private readonly pool: Pool;

   constructor({ url, onConnectionError }: DatabaseOptions) {
      this.pool = new Pool({
         connectionString: url,
         application_name: "kiseki-api",
         connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
      });
      // Without a listener, a broken idle connection would crash the whole process. The pool replaces it;
      // the next query that fails reports its own error.
      this.pool.on("error", onConnectionError);
      this.transactions = new TransactionRunner(drizzle({ client: this.pool }));
   }

   /**
    * Checks that the API's role can't get around row-level security (decision 021): not a superuser,
    * no BYPASSRLS, can't create roles or databases, and a member of no other role.
    * @throws {Error} naming the role, so a misconfigured server refuses to start instead of leaking data.
    */
   async assertSafeRole(): Promise<void> {
      // Returns a row only when the role is unsafe.
      const { rows } = await this.pool.query<{ role: string }>(`
         SELECT r.rolname AS role
         FROM pg_roles r
         WHERE r.rolname = current_user
           AND (r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolcreatedb
                OR EXISTS (SELECT FROM pg_auth_members m WHERE m.member = r.oid))
      `);
      const [unsafe] = rows;
      if (unsafe !== undefined) {
         throw new Error(
            `The API's database role "${unsafe.role}" could get around row-level security. ` +
               "Connect as kiseki_app (created by the bootstrap script).",
         );
      }
   }

   /** True when Postgres answers a query, false otherwise. Never throws: it feeds the readiness check. */
   async isReachable(): Promise<boolean> {
      try {
         await this.pool.query("SELECT 1");
         return true;
      } catch {
         return false;
      }
   }

   /** Closes every connection, after the queries still running finish. */
   async close(): Promise<void> {
      await this.pool.end();
   }
}
