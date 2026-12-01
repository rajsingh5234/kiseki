import { baseConfig } from "@kiseki/vitest-config/base";
import { mergeConfig } from "vitest/config";

export default mergeConfig(baseConfig, {
   test: {
      // Before any test file: this run's databases on the test Postgres (decision 019). Needs `pnpm db:up`.
      globalSetup: ["src/core/database/testing/global-setup.ts"],
      coverage: {
         exclude: [
            // Entry points run in a child process (their tests start them), where coverage can't see them.
            "src/server.ts",
            "src/migrate.ts",
            // Test infrastructure, not app code: it runs for every database test.
            "src/core/database/testing/**",
         ],
      },
   },
});
