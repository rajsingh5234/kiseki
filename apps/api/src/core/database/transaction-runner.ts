import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";

import { DbSession } from "./db-session.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Opens the transactions that services work in (decision 021). Every database operation for a user runs
 * inside `runAsUser`, so row-level security always knows whose rows it may touch.
 */
export class TransactionRunner {
   private readonly database: NodePgDatabase;

   constructor(database: NodePgDatabase) {
      this.database = database;
   }

   /**
    * Runs `work` in one transaction as `userId`: it commits when `work` resolves and rolls back when it
    * throws (the error is passed on). Tables' row-level security policies read the user from the
    * `app.user_id` setting, which lasts only until this transaction ends, so a pooled connection never
    * carries it into another request.
    * @throws {Error} if `userId` isn't a UUID: a programming error, caught before touching the database.
    */
   async runAsUser<Result>(
      userId: string,
      work: (session: DbSession) => Promise<Result>,
   ): Promise<Result> {
      if (!UUID.test(userId)) throw new Error("runAsUser needs the user's UUID.");
      return this.database.transaction(async (transaction) => {
         // set_config(…, true) is the parameterised form of SET LOCAL: cleared at commit or rollback.
         await transaction.execute(sql`SELECT set_config('app.user_id', ${userId}, true)`);
         return work(new DbSession(transaction, userId));
      });
   }
}
