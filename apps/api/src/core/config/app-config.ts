import { z } from "zod";

import { type Env, parseEnv } from "./parse-env.ts";
import { postgresUrl } from "./postgres-url.ts";

const LOG_LEVELS = ["fatal", "error", "warn", "info", "debug", "trace", "silent"] as const;

const configSchema = z
   .object({
      NODE_ENV: z.enum(["development", "test", "production"]),
      PORT: z.coerce.number().int().min(1).max(65_535).default(3000),
      HOST: z.string().min(1).default("127.0.0.1"),
      LOG_LEVEL: z.enum(LOG_LEVELS).optional(),
      DATABASE_URL: postgresUrl,
   })
   .transform((vars) => ({
      env: vars.NODE_ENV,
      port: vars.PORT,
      host: vars.HOST,
      logLevel: vars.LOG_LEVEL,
      databaseUrl: vars.DATABASE_URL,
   }));

export type AppConfig = Readonly<z.infer<typeof configSchema>>;

export type LogLevel = (typeof LOG_LEVELS)[number];

/**
 * The API server's settings, checked once at startup.
 * @throws {ConfigError} listing every invalid variable at once.
 */
export function loadConfig(env: Env): AppConfig {
   return parseEnv(configSchema, env);
}
