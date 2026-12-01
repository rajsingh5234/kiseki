import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";

/**
 * The key of the Postgres advisory lock that only one migrate run may hold at a time.
 * Any fixed number works, as long as every run uses the same one and nothing else in the database does.
 */
const MIGRATION_LOCK_KEY = 4_182_731_906;

/** How long a schema change may wait for a table that a running query is using. */
const DEFAULT_LOCK_TIMEOUT_MS = 5_000;

export type RunMigrationsOptions = {
   /** The owner's connection URL (`kiseki_owner`, decision 021). */
   readonly url: string;
   /** The folder drizzle-kit writes migrations to. */
   readonly migrationsFolder: string;
   /** How long a schema change may wait for a table lock before giving up. Default 5 s. */
   readonly lockTimeoutMs?: number;
};

/**
 * Applies every migration not yet applied, in order, all in one transaction: either all of them land or none.
 * Drizzle records each one in `drizzle.__drizzle_migrations`, a schema the API's role can't read.
 * Only one run at a time: a second run waits for the first, then finds nothing left to do.
 * A schema change waits at most `lockTimeoutMs` for a busy table, then the run fails (to be retried):
 * while it waits, every query on that table would queue behind it.
 * @throws the database's error if a migration fails or times out; nothing from that run is kept.
 */
export async function runMigrations({
   url,
   migrationsFolder,
   lockTimeoutMs = DEFAULT_LOCK_TIMEOUT_MS,
}: RunMigrationsOptions): Promise<void> {
   // One connection, not a pool: the lock and the migrations must share it.
   const client = new Client({ connectionString: url, application_name: "kiseki-migrate" });
   await client.connect();
   try {
      // Drizzle reads the last applied migration, then applies the rest, with no lock in between,
      // so two deploys migrating at once could both apply the same file. This lock queues them.
      // If the connection drops, Postgres releases the lock by itself.
      await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK_KEY]);
      try {
         // Set after taking our own lock: lock_timeout also limits waiting for it, and a second deploy
         // should wait its turn rather than fail.
         await client.query("SELECT set_config('lock_timeout', $1, false)", [`${lockTimeoutMs}ms`]);
         await migrate(drizzle({ client }), { migrationsFolder });
      } finally {
         await client.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK_KEY]);
      }
   } finally {
      await client.end();
   }
}
