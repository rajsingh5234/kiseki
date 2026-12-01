import type { z } from "zod";

/** Environment variables as an entry point reads them: every value is a string or missing. */
export type Env = Readonly<Record<string, string | undefined>>;

/** The environment is invalid. The message lists every problem, one per line, and never includes values. */
export class ConfigError extends Error {
   override readonly name = "ConfigError";
}

function withoutEmptyValues(env: Env): Env {
   return Object.fromEntries(
      Object.entries(env).map(([name, value]) => [name, value?.trim() === "" ? undefined : value]),
   );
}

/**
 * Checks `env` against `schema` and returns the result, frozen. Empty values count as missing, so defaults apply.
 * @throws {ConfigError} listing every invalid variable at once.
 */
export function parseEnv<Schema extends z.ZodType>(
   schema: Schema,
   env: Env,
): Readonly<z.output<Schema>> {
   const result = schema.safeParse(withoutEmptyValues(env));

   if (!result.success) {
      const problems = result.error.issues.map(
         (issue) => `- ${issue.path.join(".")}: ${issue.message}`,
      );
      throw new ConfigError(`Invalid environment:\n${problems.join("\n")}`);
   }

   return Object.freeze(result.data);
}
