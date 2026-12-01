import { describe, expect, it } from "vitest";

import { testEnv } from "./app-config.fixture.ts";
import { loadConfig } from "./app-config.ts";
import { ConfigError } from "./parse-env.ts";

const { DATABASE_URL } = testEnv();

function captureConfigError(env: Record<string, string | undefined>): ConfigError {
   try {
      loadConfig(env);
   } catch (error) {
      if (error instanceof ConfigError) {
         return error;
      }
      throw error;
   }
   throw new Error("Expected loadConfig to throw a ConfigError");
}

describe("loadConfig", () => {
   describe("happy path", () => {
      it("applies defaults when only the required variables are set", () => {
         expect(loadConfig(testEnv({ NODE_ENV: "development" }))).toEqual({
            env: "development",
            port: 3000,
            host: "127.0.0.1",
            logLevel: undefined,
            databaseUrl: DATABASE_URL,
         });
      });

      it("reads every variable and converts PORT to a number", () => {
         const config = loadConfig({
            NODE_ENV: "production",
            PORT: "8080",
            HOST: "0.0.0.0",
            LOG_LEVEL: "warn",
            DATABASE_URL: "postgres://kiseki_app:password@db.example.com:5432/kiseki",
         });

         expect(config).toEqual({
            env: "production",
            port: 8080,
            host: "0.0.0.0",
            logLevel: "warn",
            databaseUrl: "postgres://kiseki_app:password@db.example.com:5432/kiseki",
         });
      });

      it("treats empty values as not set, so defaults apply", () => {
         const config = loadConfig(testEnv({ PORT: "", HOST: "  ", LOG_LEVEL: "" }));

         expect(config).toEqual({
            env: "test",
            port: 3000,
            host: "127.0.0.1",
            logLevel: undefined,
            databaseUrl: DATABASE_URL,
         });
      });

      it("accepts both postgres:// and postgresql:// URLs", () => {
         const url = "postgresql://kiseki_app@db.example.com/kiseki";

         expect(loadConfig(testEnv({ DATABASE_URL: url })).databaseUrl).toBe(url);
      });

      it("returns a frozen config", () => {
         expect(Object.isFrozen(loadConfig(testEnv()))).toBe(true);
      });
   });

   describe("sad path", () => {
      it("rejects a missing NODE_ENV", () => {
         expect(captureConfigError(testEnv({ NODE_ENV: undefined })).message).toContain("NODE_ENV");
      });

      it("rejects an empty NODE_ENV as missing", () => {
         expect(captureConfigError(testEnv({ NODE_ENV: "" })).message).toContain("NODE_ENV");
      });

      it("lists every invalid variable in one error", () => {
         const { message } = captureConfigError({
            NODE_ENV: "staging",
            PORT: "30OO",
            LOG_LEVEL: "loud",
         });

         expect(message).toContain("Invalid environment");
         expect(message).toContain("NODE_ENV");
         expect(message).toContain("PORT");
         expect(message).toContain("LOG_LEVEL");
         expect(message).toContain("DATABASE_URL");
      });

      it.each(["0", "70000", "3.5"])("rejects PORT=%s", (port) => {
         expect(captureConfigError(testEnv({ PORT: port })).message).toContain("PORT");
      });

      it.each([undefined, ""])("rejects a missing DATABASE_URL (%j)", (url) => {
         expect(captureConfigError(testEnv({ DATABASE_URL: url })).message).toContain(
            "DATABASE_URL: is required",
         );
      });

      it.each(["mysql://kiseki_app@127.0.0.1/kiseki", "https://example.com", "not a url"])(
         "rejects DATABASE_URL=%s",
         (url) => {
            expect(captureConfigError(testEnv({ DATABASE_URL: url })).message).toContain(
               "DATABASE_URL: must be a postgres:// or postgresql:// URL",
            );
         },
      );

      it("never repeats the database password in the error", () => {
         const { message } = captureConfigError(
            testEnv({ DATABASE_URL: "mysql://kiseki_app:secret-password@127.0.0.1/kiseki" }),
         );

         expect(message).not.toContain("secret-password");
      });

      it("throws a ConfigError, not a plain Error", () => {
         expect(() => loadConfig({})).toThrow(ConfigError);
      });
   });
});
