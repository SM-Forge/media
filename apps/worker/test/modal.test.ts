import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cliEnv } from "@media/agents";
import { asLibraryConfig } from "@media/schema";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { loadConfig } from "../src/config.js";
import { modalSay } from "../src/audio/modal.js";
import { directedSpeak } from "../src/audio/directed.js";
import { checkVoice } from "../src/audio/kokoro.js";
import { toolEnv } from "../src/audio/tools.js";

test("ADR-M31: reject audio and unknown fields before GPU admission", () => {
  execFileSync(
    "python3",
    [fileURLToPath(new URL("../modal/test_aiden.py", import.meta.url))],
    { stdio: "pipe" },
  );
});

const remote = { url: "https://voice.invalid", key: "test-only" };
const base = { STUDIO_URL: "https://studio.invalid", WORKER_TOKEN: "worker" };
test("ADR-M31: both settings or neither, worker only", () => {
  const env = {
    ...base,
    MODAL_VOICE_URL: remote.url + "/",
    MODAL_VOICE_KEY: remote.key,
  };
  expect(loadConfig(base, tmpdir()).modalVoice).toBeUndefined();
  expect(loadConfig(env, tmpdir()).modalVoice).toEqual(remote);
  for (const partial of [
    { MODAL_VOICE_URL: "" },
    { MODAL_VOICE_KEY: "" },
    { MODAL_VOICE_URL: "http://voice.invalid" },
    { MODAL_VOICE_URL: "bad" },
    { MODAL_VOICE_URL: "https://name@voice.invalid" },
  ])
    expect(() => loadConfig({ ...env, ...partial }, tmpdir())).toThrow(
      /MODAL_VOICE/,
    );
  for (const child of [cliEnv(env), toolEnv(env)])
    expect(child).not.toHaveProperty("MODAL_VOICE_KEY");
  expect(checkVoice(asLibraryConfig("aiden"), "en", "linux-cpu", true)).toEqual(
    { kind: "directed", voice: "aiden" },
  );
  expect(() =>
    checkVoice(
      { source: "clone", engine: "chatterbox", sampleAssetIds: [] },
      "en",
      "linux-cpu",
      true,
    ),
  ).toThrow(/Mac only/);
});

const id = "a".repeat(32);
const input = {
  voice: "aiden",
  lines: [{ line: 2, text: "Hello.", direction: "Calm." }],
  first: 8,
  takes: 1,
  seed: 3,
};
const wav = Buffer.from(
  "524946462600000057415645666d74201000000001000100c05d000080bb00000200100064617461020000000100",
  "hex",
);
const result = {
  files: { "02-8.wav": wav.toString("base64") },
  chip: "L4",
  seconds: 3,
  wait: 2,
};
let dir: string;
const server = vi.fn<typeof fetch>();
const start = () => server.mockResolvedValueOnce(Response.json({ id }));
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "modal-test-"));
  vi.stubGlobal(
    "fetch",
    server
      .mockReset()
      .mockImplementation(async () => new Response(null, { status: 204 })),
  );
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(dir, { recursive: true, force: true });
});
const say = (
  signal = new AbortController().signal,
  pollMs = 1,
  limitMs = 10000,
) => modalSay(remote, dir, input, signal, { pollMs, limitMs });

test("FR-VO-10: only lines and generation settings cross the wire, including retakes", async () => {
  start()
    .mockResolvedValueOnce(new Response(null, { status: 202 }))
    .mockResolvedValueOnce(Response.json(result));
  const extra = {
    ...input,
    audio: "sample",
    lines: input.lines.map((l) => ({ ...l, embedding: [1], audio: "sample" })),
  };
  await modalSay(remote, dir, extra, new AbortController().signal, {
    pollMs: 1,
  });
  expect(server.mock.calls.map(([url, init]) => [url, init?.method])).toEqual([
    [remote.url + "/", "POST"],
    [remote.url + "/" + id, "GET"],
    [remote.url + "/" + id, "GET"],
  ]);
  const init = server.mock.calls[0]![1]!;
  expect(JSON.parse(String(init.body))).toEqual(input);
  expect(init.redirect).toBe("error");
  expect(init.headers).toMatchObject({ authorization: "Bearer " + remote.key });
  expect(await readFile(join(dir, "takes", "02-8.wav"))).toEqual(wav);
});

test.each([
  { ...result, chip: "other" },
  { ...result, files: { "../wrong": "abc" } },
  { ...result, files: { "02-8.wav": "bad" } },
  { ...result, wait: -2 },
  null,
])("rejects malformed results", async (bad) => {
  start().mockResolvedValueOnce(Response.json(bad));
  await expect(say()).rejects.toThrow("unexpected result");
  expect(server.mock.calls.at(-1)?.[1]?.method).toBe("DELETE");
});

test("Studio Stop cancels a spawned job", async () => {
  const controller = new AbortController();
  start().mockImplementationOnce(async () => {
    controller.abort();
    return new Response(null, { status: 202 });
  });
  await expect(say(controller.signal)).rejects.toThrow("cancelled");
  expect(server.mock.calls.at(-1)).toMatchObject([
    remote.url + "/" + id,
    { method: "DELETE" },
  ]);
});
test("deadline cancels even while waiting for a GPU", async () => {
  start();
  await expect(say(undefined, 1000, 25)).rejects.toMatchObject({
    reason: "timeout",
  });
  expect(server.mock.calls.at(-1)?.[1]?.method).toBe("DELETE");
});
test("refusal or network failure never falls back or echoes a secret", async () => {
  const exec = vi.fn();
  server
    .mockRejectedValueOnce(new Error(remote.key))
    .mockResolvedValueOnce(new Response(remote.key, { status: 403 }))
    .mockResolvedValueOnce(Response.json({ id: "../bad" }));
  for (const message of [
    "could not be reached",
    "HTTP 403",
    "unexpected result",
  ]) {
    const run = directedSpeak(exec, dir, {
      lines: [{ text: "Hello.", pause: "normal", mood: null }],
      say: (t) => t,
      voice: "aiden",
      output: "speech.wav",
      seed: 0,
      whisperModel: "model",
      remote,
    });
    await expect(run).rejects.toThrow(message);
    await expect(run).rejects.not.toThrow(remote.key);
  }
  expect(exec).not.toHaveBeenCalled();
});
