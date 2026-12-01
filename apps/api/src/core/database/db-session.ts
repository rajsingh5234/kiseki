import type { NodePgDatabase } from "drizzle-orm/node-postgres";

/** The Drizzle transaction inside a session. Only repositories and core/database use it (decision 020). */
export type DrizzleTransaction = Parameters<Parameters<NodePgDatabase["transaction"]>[0]>[0];

/**
 * One user's database transaction, opened by `TransactionRunner.runAsUser` (decision 021).
 * Services only pass it along, as the first argument of repository methods; they never see Drizzle.
 * Row-level security limits everything done through it to `userId`'s rows.
 * Valid only inside the `runAsUser` callback that received it: once that returns, the transaction is over.
 */
export class DbSession {
   /** The user every query in this session runs as. */
   readonly userId: string;
   private readonly transaction: DrizzleTransaction;

   constructor(transaction: DrizzleTransaction, userId: string) {
      this.transaction = transaction;
      this.userId = userId;
   }

   /** For repositories only: the Drizzle transaction to run their queries on. */
   static drizzleOf(session: DbSession): DrizzleTransaction {
      return session.transaction;
   }
}
