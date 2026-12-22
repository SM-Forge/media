import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import {
  buildServer,
  JobQueue,
  JobService,
  runMigrations,
  smoke,
} from "@media/studio";
import {
  loadConfig,
  noopHandlers,
  silentLog,
  StudioClient,
  Worker,
} from "@media/worker";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, expect, test } from "vitest";
import { freshDatabase } from "../../apps/studio/test/helpers/db.js";
import type {} from "../../apps/studio/test/setup/services.js";

// V1-09: a no-op job runs end to end. The real Studio (HTTP, queue, database)
// and the real worker (claim loop, heartbeats, workdir) talk over HTTP; only
// the handler is a no-op. The same flow runs against Compose and the worker
// image on both runtimes (see the V1-09 PR).
const TOKEN = "e2e-worker-token";
let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let queue: JobQueue;
let jobs: JobService;
let app: FastifyInstance;
let studioUrl: string;

beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  queue = new JobQueue(fresh.url, {
    heartbeatSeconds: 10,
    monitorIntervalSeconds: 1,
    expireInSeconds: 60,
    retryDelaySeconds: 1,
  });
  jobs = new JobService(fresh.database.db, queue);
  await jobs.start();
  app = buildServer({
    jobs,
    workerToken: TOKEN,
    claimWaitMs: 2_000,
    claimPollMs: 100,
  });
  await app.listen({ host: "127.0.0.1", port: 0 });
  studioUrl = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await app?.close();
  await queue?.stop();
  await fresh?.drop();
});

test("over real HTTP, a claim with a body long-polls on an empty queue (Node closes the request early)", async () => {
  const client = new StudioClient(studioUrl, TOKEN);
  const started = Date.now();
  expect(await client.claim()).toBeUndefined();
  expect(Date.now() - started).toBeGreaterThanOrEqual(1_500);
});

test("a no-op job goes Studio → worker → Studio and the step waits for the owner", async () => {
  const runtime = process.platform === "darwin" ? "macos-gpu" : "linux-cpu";
  const config = loadConfig(
    {
      STUDIO_URL: studioUrl,
      WORKER_TOKEN: TOKEN,
      WORKER_RUNTIME: runtime,
      WORKER_HANDLERS: "noop",
      HEARTBEAT_MS: "200",
    },
    tmpdir(),
  );
  const worker = new Worker(
    config,
    new StudioClient(config.studioUrl, config.workerToken),
    noopHandlers,
    silentLog,
  );
  const status = smoke(fresh.database.db, jobs, {
    timeoutMs: 20_000,
    pollMs: 100,
  });
  const outcome = await worker.runOnce();
  expect(outcome).toBe("completed");
  expect(await status).toBe("waiting_owner");
});

test("a second smoke run reuses the smoke-test channel", async () => {
  const config = loadConfig(
    { STUDIO_URL: studioUrl, WORKER_TOKEN: TOKEN, WORKER_HANDLERS: "noop" },
    tmpdir(),
  );
  const worker = new Worker(
    config,
    new StudioClient(config.studioUrl, config.workerToken),
    noopHandlers,
    silentLog,
  );
  const status = smoke(fresh.database.db, jobs, {
    timeoutMs: 20_000,
    pollMs: 100,
  });
  expect(await worker.runOnce()).toBe("completed");
  expect(await status).toBe("waiting_owner");
});

test("without a worker the smoke test reports the step still running", async () => {
  expect(
    await smoke(fresh.database.db, jobs, { timeoutMs: 300, pollMs: 100 }),
  ).toBe("running");
});
