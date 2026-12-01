import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Client } from "pg";

/**
 * The key of the Postgres advisory lock that only one migrate run may hold at a time.
 * Any fixed number works, as long as every run uses the same one and nothing else in the database does.
 */
const MIGRATION_LOCK_KEY = 4_182_731_906;

export type RunMigrationsOptions = {
   /** The owner's connection URL (`kiseki_owner`, decision 021). */
   readonly url: string;
   /** The folder drizzle-kit writes migrations to. */
   readonly migrationsFolder: string;
};

/**
 * Applies every migration not yet applied, in order, all in one transaction: either all of them land or none.
 * Drizzle records each one in `drizzle.__drizzle_migrations`, a schema the API's role can't read.
 * Only one run at a time: a second run waits for the first, then finds nothing left to do.
 * @throws the database's error if a migration fails; nothing from that run is kept.
 */
export async function runMigrations({
   url,
   migrationsFolder,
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
         await migrate(drizzle({ client }), { migrationsFolder });
      } finally {
         await client.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK_KEY]);
      }
   } finally {
      await client.end();
   }
}
