import type { Database } from "#core/database/database.ts";
import type { ApiModule } from "#core/http/api-module.ts";
import { createHealthModule } from "#modules/health/index.ts";

/** What the modules are built from: created once by the entry point and shared. */
export type AppDependencies = {
   readonly database: Database;
};

export function composeModules({ database }: AppDependencies): readonly ApiModule[] {
   return [
      createHealthModule({
         checks: [{ name: "database", check: () => database.isReachable() }],
      }),
   ];
}
