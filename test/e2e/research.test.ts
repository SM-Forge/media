import { readFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { ClaudeCliRunner, type Exec } from "@media/agents";
import { VideoDetail, type ScriptOutput } from "@media/schema";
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
  // Short timings, so a retried attempt comes back within the test.
  queue = new JobQueue(fresh.url, {
    heartbeatSeconds: 10,
    monitorIntervalSeconds: 1,
    expireInSeconds: 60,
    retryDelaySeconds: 1,
  });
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

test("the owner approves the brief and the worker writes the script, held to the script rules", async () => {
  const load = async (path: string) =>
    JSON.parse(
      await readFile(
        new URL(
          `../../apps/worker/test/fixtures/${path}.json`,
          import.meta.url,
        ),
        "utf8",
      ),
    );
  // Nothing to send, so the script ends with a question (FR-SC-5).
  const asking = structuredClone(
    await load("script/en-script"),
  ) as ScriptOutput;
  asking.ending = "vote";
  asking.sections.at(-1)!.text = "Which one would save you the most typing?";
  const outputs = [
    await load("research/text-brief"),
    // Each attempt writes the script, then reads it again (FR-SC-7).
    await load("script/mixed-language"),
    await load("script/mixed-language"),
    asking,
    asking,
  ];
  const exec: Exec = async () => ({
    code: 0,
    stdout: JSON.stringify({
      type: "result",
      subtype: "success",
      is_error: false,
      structured_output: outputs.shift(),
    }),
    stderr: "",
    timedOut: false,
    durationMs: 10,
  });
  const created = await fetch(`${studioUrl}/api/videos`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      channelId,
      title: "Git aliases",
      topic: { type: "text", text: "git aliases that save typing" },
    }),
  });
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
  const video = async () =>
    VideoDetail.parse(
      await (await fetch(`${studioUrl}/api/videos/${id}`)).json(),
    );
  expect(await worker.runOnce()).toBe("completed");
  const research = (await video()).steps[1]!;
  const approved = await fetch(`${studioUrl}/api/steps/${research.id}/gate`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ action: "approve" }),
  });
  expect(approved.status).toBe(200);

  // Both readings mix languages: the attempt fails as invalid output and is retried.
  expect(await worker.runOnce()).toBe("failed");
  let outcome = await worker.runOnce();
  for (let i = 0; outcome === "idle" && i < 20; i += 1)
    outcome = await worker.runOnce();
  expect(outcome).toBe("completed");
  const script = (await video()).steps.find((s) => s.kind === "script")!;
  expect([script.version, script.status]).toEqual([1, "waiting_owner"]);
  expect(script.output).toEqual({ ...(asking as object), sums: [] });
});
