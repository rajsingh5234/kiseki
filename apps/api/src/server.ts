import closeWithGrace from "close-with-grace";

import { type AppConfig, loadConfig } from "#core/config/app-config.ts";
import { ConfigError } from "#core/config/parse-env.ts";
import { Database } from "#core/database/database.ts";

import { buildApp } from "./app.ts";
import { composeModules } from "./composition-root.ts";

const SHUTDOWN_TIMEOUT_MS = 10_000;

function readConfig(): AppConfig {
   try {
      return loadConfig(process.env);
   } catch (error) {
      if (error instanceof ConfigError) {
         console.error(error.message);
         process.exit(1);
      }
      throw error;
   }
}

const config = readConfig();
const database = new Database({
   url: config.databaseUrl,
   // Runs only later, once `app` exists: a broken idle connection is replaced by the pool, so just report it.
   onConnectionError: (error) => app.log.error({ err: error }, "a database connection broke"),
});
const app = buildApp(config, composeModules({ database }));

closeWithGrace({ delay: SHUTDOWN_TIMEOUT_MS, logger: app.log }, async ({ signal, err }) => {
   if (err) {
      app.log.error({ err }, "crashed: shutting down");
   } else {
      app.log.info({ signal }, "shutting down");
   }
   await app.close();
   await database.close();
});

try {
   // Decision 021: refuse to serve anyone if the database role could get around row-level security.
   await database.assertSafeRole();
   await app.listen({ host: config.host, port: config.port });
} catch (error) {
   app.log.fatal({ err: error }, "could not start the server");
   await database.close();
   process.exit(1);
}
