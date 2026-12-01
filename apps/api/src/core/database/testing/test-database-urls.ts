// Where the tests' databases are and how to reach them (decision 019).
// Tests use the local Postgres (compose.yaml) or CI's throwaway one. Both have the same roles with the same
// throwaway passwords, so tests need no configuration. Never used outside tests.

/** Docker's own admin, which only exists locally and in CI. It creates and drops test databases. */
const DEFAULT_ADMIN_URL = "postgres://postgres:kiseki_local@127.0.0.1:5432/postgres";

const OWNER = { user: "kiseki_owner", password: "kiseki_owner_local" } as const;
const APP = { user: "kiseki_app", password: "kiseki_app_local" } as const;

/** Connections to one test database, one per role. */
export type TestDatabaseUrls = {
   /** As `kiseki_owner`: for migrations, and for setting up what a test needs. */
   readonly owner: string;
   /** As `kiseki_app`: what the code under test uses, so grants and row-level security apply. */
   readonly app: string;
};

/**
 * The admin connection, to the "postgres" maintenance database (test databases are created from there).
 * `TEST_DATABASE_ADMIN_URL` overrides it, e.g. for a Postgres on another port.
 */
export function adminUrl(): string {
   return process.env.TEST_DATABASE_ADMIN_URL ?? DEFAULT_ADMIN_URL;
}

/** The owner and app connections to `database`, on the same server as the admin connection. */
export function testDatabaseUrls(database: string): TestDatabaseUrls {
   return { owner: urlFor(OWNER, database), app: urlFor(APP, database) };
}

/** The name of a test run's template database. */
export function templateName(run: string): string {
   return `${run}_template`;
}

/** The name of a test run's database for one Vitest worker (`VITEST_POOL_ID`, 1 to the worker count). */
export function workerDatabaseName(run: string, worker: number): string {
   return `${run}_w${worker}`;
}

function urlFor(
   role: { readonly user: string; readonly password: string },
   database: string,
): string {
   const url = new URL(adminUrl());
   url.username = role.user;
   url.password = role.password;
   url.pathname = `/${database}`;
   return url.toString();
}
