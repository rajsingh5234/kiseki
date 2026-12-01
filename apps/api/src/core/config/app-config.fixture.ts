import { type AppConfig, loadConfig } from "./app-config.ts";

type Env = Record<string, string | undefined>;

/**
 * The one valid environment for tests: every required variable, with safe placeholder values.
 * Tests override only what they're about, e.g. `testEnv({ PORT: "abc" })`; `undefined` removes a variable.
 * A new required variable is added here once.
 */
export function testEnv(overrides: Env = {}): Env {
   return {
      NODE_ENV: "test",
      // A valid placeholder; tests that use the database get their own URL from the test setup.
      DATABASE_URL: "postgres://kiseki_app:test@127.0.0.1:5432/kiseki_test",
      ...overrides,
   };
}

export function testConfig(overrides: Partial<AppConfig> = {}): AppConfig {
   return Object.freeze({ ...loadConfig(testEnv()), ...overrides });
}
