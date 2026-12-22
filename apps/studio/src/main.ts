import { buildServer } from "./api/server.js";
import { loadConfig } from "./config.js";
import { connect } from "./db/client.js";

const config = loadConfig();
const database = config.databaseUrl ? connect(config.databaseUrl) : undefined;
const app = buildServer({ ping: database?.ping, logLevel: config.logLevel });

await app.listen({ port: config.port, host: config.host });
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => {
    void app.close().then(async () => {
      await database?.close();
      process.exit(0);
    });
  });
}
