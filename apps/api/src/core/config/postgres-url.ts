import { z } from "zod";

/**
 * A required Postgres connection URL: `postgres://…` or `postgresql://…`.
 * Its errors name the problem but never repeat the value, because the URL holds a password.
 */
export const postgresUrl = z.url({
   protocol: /^postgres(ql)?$/,
   error: (issue) =>
      issue.input === undefined ? "is required" : "must be a postgres:// or postgresql:// URL",
});
