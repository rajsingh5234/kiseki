# 021: Database roles, permissions and transactions

- **Date:** 2026-12-01
- **Status:** Accepted
- **Builds on:** [decision 019](019-database-setup.md) (row-level security as a second safety net)

## Context

Decision 019 chose two database roles (`kiseki_owner`, `kiseki_app`) and a transaction per service operation that sets `app.user_id`. Before writing the database core we decided who creates the roles, how the app role gets its permissions, and how a transaction reaches the repositories, after reading Neon's documentation, project write-ups on least-privilege roles, Postgres permission guides, and how Midday, Documenso, Twenty and Medusa pass transactions.

## Choice

- **A bootstrap script creates the roles**, run once per environment with admin rights and safe to run again. It creates both roles with plain SQL (`CREATE ROLE`), passwords from the environment; `kiseki_app` is explicitly `NOSUPERUSER NOBYPASSRLS NOCREATEROLE NOCREATEDB` and gets only `CONNECT` on the database and `USAGE` on the schema. Locally, the Postgres image runs it on first start (`/docker-entrypoint-initdb.d`); in production it is run once at the hosting step.
- **The API checks its own role at startup** and refuses to start if it is a superuser or can bypass row-level security, so a misconfigured role fails loudly instead of leaking data.
- **Explicit grants per table:** the migration that creates a table also grants `kiseki_app` exactly what it needs, as plain SQL written after `drizzle-kit generate` and before the pull request. Study events get `SELECT, INSERT` only (append-only, enforced by Postgres); shared content gets `SELECT` only. A forgotten grant fails closed ("permission denied"), and tests run as `kiseki_app`, so they catch it. Account deletion will get its own reviewed permission when it is built.
- **The transaction is passed explicitly:** `runAsUser(userId, async (session) => …)` opens a transaction, runs `set_config('app.user_id', …, true)` first, and hands over a `session`. Every repository method takes the `session` as its first parameter. `DbSession` is our own type: services only pass it along, and only repositories know it holds a Drizzle transaction. It can only come from `runAsUser`, so a query outside it doesn't compile.

## Added 2026-12-01: hardening after a review

A review of the whole database setup against best-practice checklists added:

- **Safety limits on the API's role** (set in the bootstrap script, so they also hold through a connection pooler): `statement_timeout` 15 s, `idle_in_transaction_session_timeout` 30 s, `transaction_timeout` 60 s; `search_path` fixed to `public` and the time zone to UTC for both roles. Migrations (`kiseki_owner`) have no time limits.
- **Startup waits instead of exiting** when Postgres doesn't answer: the server runs, `/health/ready` answers 503, and the role check is retried every 2 s (a restart can't fix a database outage, and exiting causes restart loops). An unsafe role still stops the server at once. The pool is closed in Fastify's `onClose` hook, after requests finish.
- **Migrations wait at most 5 s for a busy table** (`lock_timeout`, set after the migration lock), then fail to be retried, instead of queuing every query on that table behind them.
- **Functions the owner creates aren't runnable by everyone** (`ALTER DEFAULT PRIVILEGES … REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC`, in `database-access.sql`).
- **A guard test** on the migrated database fails if a table lacks enabled and forced row-level security (except a short list of shared-content tables) or has no policy, if a view runs as its owner, if a materialized view exists, or if a function is `SECURITY DEFINER`.

### Writing a table (checklist)

- Enable **and** force row-level security; add the table's grants for `kiseki_app` in the same migration.
- One policy per command (`SELECT`, `INSERT`, `UPDATE`, `DELETE`), each with `USING` and, where rows are written, `WITH CHECK`. `DELETE` is limited by its `USING` rule: give it its own policy, or a user could delete every row they can read.
- Read the user as `(SELECT nullif(current_setting('app.user_id', true), '')::uuid)`: the sub-select is computed once per query instead of once per row, and an unset user matches nothing.
- Index `user_id`, so policies stay fast.
- Views are created `WITH (security_invoker = true)`; no materialized views over users' data; no `SECURITY DEFINER` functions without a review.
- Unique and foreign-key checks can reveal that another user's row exists (they bypass row-level security): choose constraints with that in mind.

## Alternatives

- **Roles in a migration:** the migration role would need `CREATEROLE`, and passwords would sit in committed SQL.
- **Roles from the hosting dashboard:** on Neon they inherit `neon_superuser`, which bypasses row-level security, and the membership can't be removed.
- **Default privileges for every new table (Neon's example):** nothing to remember per table, but every table starts fully writable; read-only and append-only tables depend on remembering a `REVOKE`.
- **Repositories built per transaction:** no extra parameter, but services construct their own repositories, against our dependency-injection rule.
- **A hidden context (`AsyncLocalStorage`, as in nestjs-cls, drizzle-tx, MikroORM):** the shortest code, but the transaction's path is invisible and some async patterns lose it; the products we checked all pass it explicitly.

## Why

Least privilege that fails closed, enforced by Postgres rather than by memory: the app role can't bypass row-level security, can only do what each table allows, and can't run a query without the current user set. Passing the session explicitly keeps the transaction visible and checked by TypeScript, as Midday does with Drizzle.

## Sources

- Neon, [manage database access](https://neon.com/docs/manage/database-access), [manage roles](https://neon.com/docs/manage/roles); least-privilege runtime roles on Neon: [splitsmith #1651](https://github.com/mandakan/splitsmith/pull/1651), [avengers-stat-center #77](https://github.com/AvengersMobControl/avengers-stat-center/pull/77), [tsek #298](https://github.com/Anthonyiwnl/tsek/pull/298).
- PostgreSQL SME Cookbook, [default privileges](https://postgresql.codeguides.io/roles-permissions-rls/default-privileges/); ServerCake, [roles and least privilege](https://servercake.in/guides/postgresql-for-production/least-privilege-roles).
- NestJS, [Drizzle](https://docs.nestjs.com/data/drizzle); Midday, [query functions](https://github.com/midday-ai/midday/blob/main/packages/db/src/queries/tags.ts); Documenso, [code style: transactions](https://github.com/documenso/documenso/blob/main/CODE_STYLE.md); Wilson Chow, [Drizzle and Postgres RLS](https://slchow.com/en/notes/multi-tenant-backend-drizzle-hono-better-auth).
