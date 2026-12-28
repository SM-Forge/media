import { describe, expect, test } from "vitest";
import type { Lane } from "@media/schema";
import { NoLanesError, StudioClient, StudioError } from "../src/index.js";

const job = {
  id: "6f1c1b7e-0000-4000-8000-000000000001",
  kind: "script",
  stepId: "6f1c1b7e-0000-4000-8000-000000000002",
  stepVersion: 1,
  attempt: 1,
  input: {},
};

function fakeFetch(status: number, body?: unknown) {
  const requests: { url: string; init: RequestInit }[] = [];
  const impl = (async (url: string, init: RequestInit) => {
    requests.push({ url, init });
    return new Response(body === undefined ? null : JSON.stringify(body), {
      status,
    });
  }) as unknown as typeof fetch;
  return { impl, requests };
}

describe("StudioClient", () => {
  test("claim sends the bearer token and parses the job; 204 means none", async () => {
    const f = fakeFetch(200, { job });
    expect(
      await new StudioClient("http://studio", "tok", f.impl).claim(),
    ).toEqual(job);
    expect(f.requests[0]!.url).toBe("http://studio/api/worker/jobs/claim");
    expect(
      (f.requests[0]!.init.headers as Record<string, string>).authorization,
    ).toBe("Bearer tok");
    expect(
      await new StudioClient(
        "http://studio",
        "tok",
        fakeFetch(204).impl,
      ).claim(),
    ).toBeUndefined();
  });
  test("a lane has its own address; 404 there says the Studio is older", async () => {
    const f = fakeFetch(200, { job });
    const claim = (impl: typeof fetch, lane?: Lane) =>
      new StudioClient("http://studio", "tok", impl).claim(
        undefined,
        undefined,
        lane,
      );
    expect(await claim(f.impl, "ai")).toEqual(job);
    expect(f.requests[0]!.url).toBe("http://studio/api/worker/lanes/ai/claim");
    const older = fakeFetch(404, { error: "not found" }).impl;
    await expect(claim(older, "ai")).rejects.toThrow(NoLanesError);
    await expect(claim(older)).rejects.toThrow(StudioError);
    await expect(
      claim(fakeFetch(503, { error: "x" }).impl, "ai"),
    ).rejects.toThrow(StudioError);
  });
  test("each answer to a claim says until when to stay awake, or nothing (FR-PL-12)", async () => {
    const told: (string | null)[] = [];
    const until = "2026-12-27T22:05:00.000Z";
    const answers = [
      new Response(null, { status: 204, headers: { "x-awake-until": until } }),
      Response.json({ job }, { headers: { "x-awake-until": until } }),
      new Response(null, { status: 204 }),
    ];
    const studio = new StudioClient(
      "http://s",
      "t",
      async () => answers.shift()!,
      (instant) => told.push(instant),
    );
    expect(await studio.claim()).toBeUndefined();
    expect(await studio.claim()).toEqual(job);
    // An older Studio, or no video that waits.
    await studio.claim();
    expect(told).toEqual([until, until, null]);
  });
  test("a malformed job is refused", async () => {
    await expect(
      new StudioClient(
        "http://s",
        "t",
        fakeFetch(200, { job: { id: 1 } }).impl,
      ).claim(),
    ).rejects.toThrow();
  });
  test("heartbeat: 200 active, 409 taken back, other errors throw", async () => {
    expect(
      await new StudioClient(
        "http://s",
        "t",
        fakeFetch(200, { status: "ok" }).impl,
      ).heartbeat(job.id),
    ).toBe(true);
    expect(
      await new StudioClient(
        "http://s",
        "t",
        fakeFetch(409, { error: "x" }).impl,
      ).heartbeat(job.id),
    ).toBe(false);
    await expect(
      new StudioClient(
        "http://s",
        "t",
        fakeFetch(500, { error: "x" }).impl,
      ).heartbeat(job.id),
    ).rejects.toThrow(StudioError);
  });
  test("complete and fail post their bodies; errors carry the status", async () => {
    const f = fakeFetch(200, { status: "completed" });
    expect(
      await new StudioClient("http://s", "t", f.impl).complete(job.id, {
        output: {},
        assetIds: [],
      }),
    ).toEqual({ status: "completed" });
    expect(JSON.parse(f.requests[0]!.init.body as string)).toEqual({
      output: {},
      assetIds: [],
    });
    const err = await new StudioClient(
      "http://s",
      "t",
      fakeFetch(422, { error: "bad" }).impl,
    )
      .fail(job.id, { reason: "error", detail: "x" })
      .catch((e: StudioError) => e);
    expect(err).toBeInstanceOf(StudioError);
    expect((err as StudioError).status).toBe(422);
  });
  test.each([
    [{ reportsAttempt: true }, { attempt: 2 }],
    // A Studio from before refuses a completion with a field it does not know.
    [{}, {}],
  ])(
    "names the attempt only to a Studio that says it takes it: %o",
    async (said, sent) => {
      const claimed = fakeFetch(200, { job, ...said });
      const after = fakeFetch(200, { status: "ok" });
      let impl = claimed.impl;
      const client = new StudioClient("http://s", "t", (...args) =>
        impl(...args),
      );
      await client.claim();
      impl = after.impl;
      await client.heartbeat(job.id, undefined, 2);
      await client.complete(job.id, { output: {}, assetIds: [] }, 2);
      await client.fail(job.id, { reason: "error", detail: "x" }, 2);
      expect(
        after.requests.map((r) => JSON.parse(r.init.body as string)),
      ).toEqual([
        sent,
        { output: {}, assetIds: [], ...sent },
        { reason: "error", detail: "x", ...sent },
      ]);
    },
  );
  test("assets: create, then upload to the presigned URL", async () => {
    const created = { assetId: job.stepId, uploadUrl: "http://store/put" };
    expect(
      await new StudioClient(
        "http://s",
        "t",
        fakeFetch(200, created).impl,
      ).createAsset({
        kind: "voice_take",
        bytes: 3,
        sha256: "a".repeat(64),
        mime: "audio/wav",
        jobId: job.id,
      }),
    ).toEqual(created);
    const up = fakeFetch(200);
    await new StudioClient("http://s", "t", up.impl).upload(
      "http://store/put",
      new Uint8Array([1, 2, 3]),
      "audio/wav",
    );
    expect(up.requests[0]!.init.method).toBe("PUT");
    await expect(
      new StudioClient("http://s", "t", fakeFetch(403).impl).upload(
        "http://store/put",
        new Uint8Array(),
        "audio/wav",
      ),
    ).rejects.toThrow(/upload: HTTP 403/);
  });
  test("download reads the bytes behind a signed URL (V1-27b)", async () => {
    const f = fakeFetch(200, "RIFF");
    expect(
      new TextDecoder().decode(
        await new StudioClient("http://s", "t", f.impl).download(
          "http://store/get",
        ),
      ),
    ).toBe('"RIFF"');
    expect(f.requests[0]!.url).toBe("http://store/get");
    await expect(
      new StudioClient("http://s", "t", fakeFetch(403).impl).download(
        "http://store/get",
      ),
    ).rejects.toThrow(/download: HTTP 403/);
  });
  test("assetUrl reads a signed download URL for an asset", async () => {
    const f = fakeFetch(200, {
      url: "http://store/get",
      expiresAt: "2026-12-22T00:00:00.000Z",
    });
    expect(
      await new StudioClient("http://s", "t", f.impl).assetUrl(job.stepId),
    ).toBe("http://store/get");
    expect(f.requests[0]!.url).toBe(
      `http://s/api/worker/assets/${job.stepId}/url`,
    );
    await expect(
      new StudioClient("http://s", "t", fakeFetch(404).impl).assetUrl(
        job.stepId,
      ),
    ).rejects.toThrow();
  });
});

test("V14-3: only on request, once across lanes, without waiting to take a job", async () => {
  let finish!: (value: null) => void;
  let calls = 0;
  const read = () => {
    calls++;
    return new Promise<null>((resolve) => {
      finish = resolve;
    });
  };
  let request = false;
  let probes = 0;
  const bodies: unknown[] = [];
  const client = new StudioClient(
    "http://studio",
    "test",
    async (_url, init) => {
      bodies.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ job }), {
        headers: request ? { "x-read-ai-limits": "1" } : {},
      });
    },
    undefined,
    read,
    async () => {
      probes++;
    },
  );
  await client.claim();
  expect(calls).toBe(0);
  request = true;
  expect(await Promise.all([client.claim(), client.claim()])).toEqual([
    job,
    job,
  ]);
  client.reportClaude(null);
  finish(null);
  await Promise.resolve();
  await Promise.resolve();
  await client.claim();
  expect(bodies.at(-1)).toEqual({
    limits: {
      checkedAt: expect.any(Number),
      "claude-cli": null,
      "codex-cli": null,
    },
  });
  await client.claim();
  expect(bodies.at(-1)).toEqual({});
  expect(calls).toBe(1);
  expect(probes).toBe(0);
});

test("only the explicit planner header requests a Claude probe", async () => {
  let probes = 0;
  const client = new StudioClient(
    "http://studio",
    "test",
    async () =>
      new Response(null, { status: 204, headers: { "x-probe-claude": "1" } }),
    undefined,
    undefined,
    async () => {
      probes++;
    },
  );
  await client.claim();
  expect(probes).toBe(1);
});
