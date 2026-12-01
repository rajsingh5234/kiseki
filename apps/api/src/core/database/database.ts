import { setTimeout as sleep } from "node:timers/promises";

import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

import { TransactionRunner } from "./transaction-runner.ts";

/** Waiting longer than this for a free connection fails the request instead of hanging it. */
const CONNECT_TIMEOUT_MS = 5_000;
/** How often startup asks again while Postgres doesn't answer. */
const DEFAULT_RETRY_MS = 2_000;

export type DatabaseOptions = {
   /** The API's connection URL, as `kiseki_app` (decision 021). */
   readonly url: string;
   /** Called when a connection that was waiting in the pool breaks, e.g. while Postgres restarts. */
   readonly onConnectionError: (error: Error) => void;
};

export type ConfirmSafeRoleOptions = {
   /** Called each time Postgres doesn't answer yet, with the reason. */
   readonly onWaiting: (error: unknown) => void;
   /** How long to wait before asking again. Default 2 s. */
   readonly retryMs?: number;
};

/** The API's database role could get around row-level security: a setup mistake, so the server must stop. */
export class UnsafeDatabaseRoleError extends Error {
   override readonly name = "UnsafeDatabaseRoleError";
}

/**
 * The API's connection to Postgres: a pool of connections, shared by every request. One per process,
 * created at startup and closed on shutdown.
 */
export class Database {
   /** Where services start their transactions (`runAsUser`). */
   readonly transactions: TransactionRunner;
   private readonly pool: Pool;
   private safeRoleConfirmed = false;
   private closed = false;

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
    * @throws {UnsafeDatabaseRoleError} naming the role; or the connection error if Postgres doesn't answer.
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
         throw new UnsafeDatabaseRoleError(
            `The API's database role "${unsafe.role}" could get around row-level security. ` +
               "Connect as kiseki_app (created by the bootstrap script).",
         );
      }
      this.safeRoleConfirmed = true;
   }

   /**
    * Confirms the role is safe, asking again every `retryMs` while Postgres doesn't answer, so the server
    * can start and report "not ready" instead of crashing in a loop while the database is down.
    * Stops quietly once the database is closed (shutdown).
    * @throws {UnsafeDatabaseRoleError} at once if the role is unsafe: waiting can't fix a setup mistake.
    */
   async confirmSafeRole({
      onWaiting,
      retryMs = DEFAULT_RETRY_MS,
   }: ConfirmSafeRoleOptions): Promise<void> {
      if (this.closed) return;
      try {
         await this.assertSafeRole();
      } catch (error) {
         if (error instanceof UnsafeDatabaseRoleError) throw error;
         onWaiting(error);
         await sleep(retryMs);
         await this.confirmSafeRole({ onWaiting, retryMs });
      }
   }

   /** True when Postgres answers a query, false otherwise. Never throws. */
   async isReachable(): Promise<boolean> {
      try {
         await this.pool.query("SELECT 1");
         return true;
      } catch {
         return false;
      }
   }

   /** Ready to serve users: the role is confirmed safe and Postgres answers. Never throws: it feeds readiness. */
   async isReady(): Promise<boolean> {
      return this.safeRoleConfirmed && (await this.isReachable());
   }

   /** Closes every connection, after the queries still running finish. Safe to call more than once. */
   async close(): Promise<void> {
      if (this.closed) return;
      this.closed = true;
      await this.pool.end();
   }
}
