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
