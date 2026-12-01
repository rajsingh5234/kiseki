-- The access rules for one Kiseki database (decision 021), applied to whichever database this runs in.
-- Used by bootstrap.sh (the real database) and by the test setup (the test template and every copy),
-- so all of them follow the same rules. Needs admin rights and both roles. Safe to run again.

DO $$
BEGIN
   -- The owner may create tables in this database's "public" schema (Postgres 15+), and nowhere else.
   EXECUTE format('ALTER DATABASE %I OWNER TO kiseki_owner', current_database());

   -- Every role may connect to a new database by default, and a copy made from a template
   -- doesn't keep this rule (only what's inside the database is copied). Allow only our two roles.
   EXECUTE format('REVOKE ALL ON DATABASE %I FROM PUBLIC', current_database());
   EXECUTE format('GRANT CONNECT ON DATABASE %I TO kiseki_owner, kiseki_app', current_database());
END
$$;

-- Only the owner creates things in "public" (the Postgres 15+ default, stated so it holds everywhere).
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
-- kiseki_app may look inside; each table's migration grants what it may do with that table.
GRANT USAGE ON SCHEMA public TO kiseki_app;

-- Every role may run a new function by default. Functions the owner creates run only where a migration
-- grants it, like tables (a SECURITY DEFINER function runs with the owner's rights, so it could get around
-- row-level security). Stored in this database, so test copies keep it.
ALTER DEFAULT PRIVILEGES FOR ROLE kiseki_owner REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
