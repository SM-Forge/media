import { readFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { ClaudeCliRunner, type Exec } from "@media/agents";
import { VideoDetail } from "@media/schema";
import {
  buildServer,
  JobQueue,
  JobService,
  runMigrations,
} from "@media/studio";
import {
  createHandlers,
  loadConfig,
  silentLog,
  StudioClient,
  Worker,
} from "@media/worker";
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, expect, test } from "vitest";
import { channel } from "../../apps/studio/src/db/schema.js";
import { freshDatabase } from "../../apps/studio/test/helpers/db.js";
import { channelInput } from "../../apps/studio/test/helpers/fixtures.js";
import type {} from "../../apps/studio/test/setup/services.js";

// V1-14 end to end: the owner's manual topic → research job → the real worker
// and research handler (the CLI run replayed from a fixture) → the brief
// waits at the owner's gate, every number traced to a sourced fact.
const TOKEN = "e2e-worker-token";
let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let queue: JobQueue;
let app: FastifyInstance;
let studioUrl: string;
let channelId: string;

beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  queue = new JobQueue(fresh.url);
  const jobs = new JobService(fresh.database.db, queue);
  await jobs.start();
  app = buildServer({
    db: fresh.database.db,
    jobs,
    workerToken: TOKEN,
    claimWaitMs: 2_000,
    claimPollMs: 100,
  });
  await app.listen({ host: "127.0.0.1", port: 0 });
  studioUrl = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  const [c] = await fresh.database.db
    .insert(channel)
    .values(channelInput())
    .returning({ id: channel.id });
  channelId = c!.id;
});

afterAll(async () => {
  await app?.close();
  await queue?.stop();
  await fresh?.drop();
});

test("a manual topic is researched by the worker and waits for the owner", async () => {
  const brief = JSON.parse(
    await readFile(
      new URL(
        "../../apps/worker/test/fixtures/research/text-brief.json",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  const prompts: string[] = [];
  const exec: Exec = async (request) => {
    prompts.push(request.stdin);
    return {
      code: 0,
      stdout: JSON.stringify({
        type: "result",
        subtype: "success",
        is_error: false,
        structured_output: brief,
      }),
      stderr: "",
      timedOut: false,
      durationMs: 10,
    };
  };
  const created = await fetch(`${studioUrl}/api/videos`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      channelId,
      title: "Git aliases",
      topic: { type: "text", text: "git aliases that save typing" },
    }),
  });
  expect(created.status).toBe(201);
  const { id } = (await created.json()) as { id: string };

  const config = loadConfig(
    { STUDIO_URL: studioUrl, WORKER_TOKEN: TOKEN, HEARTBEAT_MS: "200" },
    tmpdir(),
  );
  const worker = new Worker(
    config,
    new StudioClient(config.studioUrl, config.workerToken),
    createHandlers({ "claude-cli": new ClaudeCliRunner(exec) }),
    silentLog,
  );
  expect(await worker.runOnce()).toBe("completed");
  expect(prompts[0]).toContain("Topic: git aliases that save typing");

  const video = VideoDetail.parse(
    await (await fetch(`${studioUrl}/api/videos/${id}`)).json(),
  );
  expect(video.steps.map((s) => [s.kind, s.status])).toEqual([
    ["topic", "approved"],
    ["research", "waiting_owner"],
  ]);
  expect(video.steps[1]!.output).toEqual(brief);
});
