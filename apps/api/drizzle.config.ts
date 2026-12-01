import { defineConfig } from "drizzle-kit";

// Settings for drizzle-kit, the migration tool (decision 019). It only generates and checks
// migration files here, so it needs no database URL: our own migrate script applies them.
export default defineConfig({
   dialect: "postgresql",
   // Each module defines its own tables next to its code, e.g. src/modules/routine/routine.tables.ts.
   schema: "./src/**/*.tables.ts",
   // Generated SQL files, reviewed in pull requests and never edited after they're merged.
   out: "./src/core/database/migrations",
   // Ask before any risky change if someone runs a command that alters a database directly.
   strict: true,
});
