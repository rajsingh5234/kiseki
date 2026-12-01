import { describe, expect, it, vi } from "vitest";

import {
   adminUrl,
   templateName,
   testDatabaseUrls,
   workerDatabaseName,
} from "./test-database-urls.ts";

describe("test database URLs", () => {
   describe("happy path", () => {
      it("uses the local Docker admin by default", () => {
         vi.stubEnv("TEST_DATABASE_ADMIN_URL", undefined);

         expect(adminUrl()).toBe("postgres://postgres:kiseki_local@127.0.0.1:5432/postgres");
      });

      it("builds one URL per role for a database, on the admin's server", () => {
         vi.stubEnv("TEST_DATABASE_ADMIN_URL", undefined);

         expect(testDatabaseUrls("kiseki_test_abc_w1")).toEqual({
            owner: "postgres://kiseki_owner:kiseki_owner_local@127.0.0.1:5432/kiseki_test_abc_w1",
            app: "postgres://kiseki_app:kiseki_app_local@127.0.0.1:5432/kiseki_test_abc_w1",
         });
      });

      it("follows TEST_DATABASE_ADMIN_URL to another server", () => {
         vi.stubEnv("TEST_DATABASE_ADMIN_URL", "postgres://admin:pw@db.internal:6543/postgres");

         expect(adminUrl()).toBe("postgres://admin:pw@db.internal:6543/postgres");
         expect(testDatabaseUrls("t").app).toBe(
            "postgres://kiseki_app:kiseki_app_local@db.internal:6543/t",
         );
      });

      it("names a run's template and worker databases", () => {
         expect(templateName("kiseki_test_abc")).toBe("kiseki_test_abc_template");
         expect(workerDatabaseName("kiseki_test_abc", 3)).toBe("kiseki_test_abc_w3");
      });
   });

   describe("sad path", () => {
      it("rejects an admin URL that isn't a URL", () => {
         vi.stubEnv("TEST_DATABASE_ADMIN_URL", "not a url");

         expect(() => testDatabaseUrls("t")).toThrow(TypeError);
      });
   });
});
