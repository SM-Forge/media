import { buildServer } from "./api/server.js";
import { loadConfig } from "./config.js";
import { connect } from "./db/client.js";
import { runMigrations } from "./db/migrate.js";
import { JobQueue } from "./jobs/queue.js";
import { JobService } from "./jobs/service.js";

const config = loadConfig();

if (process.argv[2] === "migrate") {
  // The chart's migration job, and the `migrate` service in compose.yaml.
  if (!config.databaseUrl)
    throw new Error("DATABASE_URL is required to migrate");
  const database = connect(config.databaseUrl);
  try {
    await runMigrations(database);
    console.log(JSON.stringify({ level: 30, msg: "migrations applied" }));
  } finally {
    await database.close();
  }
} else {
  const database = config.databaseUrl ? connect(config.databaseUrl) : undefined;
  const queue = config.databaseUrl
    ? new JobQueue(config.databaseUrl)
    : undefined;
  const jobs =
    database && queue ? new JobService(database.db, queue) : undefined;
  await jobs?.start();
  const app = buildServer({
    ping: database?.ping,
    jobs,
    workerToken: config.workerToken,
    logLevel: config.logLevel,
  });
  await app.listen({ port: config.port, host: config.host });
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.on(signal, () => {
      void app.close().then(async () => {
        await queue?.stop();
        await database?.close();
        process.exit(0);
      });
    });
  }
}
