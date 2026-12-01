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
// Fastify runs onClose hooks after it stops taking requests and the running ones finish: then the pool closes.
app.addHook("onClose", async () => {
   await database.close();
});

closeWithGrace({ delay: SHUTDOWN_TIMEOUT_MS, logger: app.log }, async ({ signal, err }) => {
   if (err) {
      app.log.error({ err }, "crashed: shutting down");
   } else {
      app.log.info({ signal }, "shutting down");
   }
   await app.close();
});

try {
   await app.listen({ host: config.host, port: config.port });
} catch (error) {
   app.log.fatal({ err: error }, "could not start the server");
   process.exit(1);
}

// /health/ready answers 503 until this confirms the role. If Postgres is down, keep waiting (a restart
// wouldn't fix it); if the role could get around row-level security, stop (decision 021).
try {
   await database.confirmSafeRole({
      onWaiting: (error) => app.log.warn({ err: error }, "waiting for the database: not ready yet"),
   });
} catch (error) {
   app.log.fatal({ err: error }, "unsafe database role: stopping");
   await app.close();
   process.exit(1);
}
