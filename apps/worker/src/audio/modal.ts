import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { ModalVoice } from "../config.js";
import { JobFailure } from "../handlers.js";
import { jsonLog } from "../log.js";

interface RequestLines {
  lines: { line: number; text: string; direction: string }[];
  voice: string;
  seed: number;
  first: number;
  takes: number;
}

function failure(reason: string, timeout = false) {
  return new JobFailure(
    timeout ? "timeout" : "error",
    `Aiden on Modal ${reason}. Try again.`,
  );
}

const invalid = () => failure("returned an unexpected result");

function wav(value: unknown) {
  if (typeof value !== "string" || value.length > 2400000) throw invalid();
  const b = Buffer.from(value, "base64");
  if (
    b.length <= 44 ||
    b.toString("base64") !== value ||
    b.toString("ascii", 0, 4) !== "RIFF" ||
    b.readUInt32LE(4) !== b.length - 8 ||
    b.toString("ascii", 8, 16) !== "WAVEfmt " ||
    b.readUInt32LE(16) !== 16 ||
    b.readUInt16LE(20) !== 1 ||
    b.readUInt16LE(22) !== 1 ||
    b.readUInt32LE(24) !== 24000 ||
    b.readUInt32LE(28) !== 48000 ||
    b.readUInt16LE(32) !== 2 ||
    b.readUInt16LE(34) !== 16 ||
    b.toString("ascii", 36, 40) !== "data" ||
    b.readUInt32LE(40) !== b.length - 44 ||
    b.length % 2
  )
    throw invalid();
  return b;
}

export async function modalSay(
  remote: ModalVoice,
  cwd: string,
  input: RequestLines,
  signal: AbortSignal,
  { pollMs = 2500, limitMs = 600_000 } = {},
) {
  const { voice, first, takes, seed } = input;
  if (voice !== "aiden") throw failure("only supports the library voice Aiden");
  const lines = input.lines.map(({ line, text, direction }) => ({
    line,
    text,
    direction,
  }));
  const deadline = AbortSignal.timeout(limitMs);
  const stop = AbortSignal.any([signal, deadline]);
  const headers = {
    authorization: `Bearer ${remote.key}`,
    "content-type": "application/json",
  };
  let id: string | undefined;
  const request = async (method: "POST" | "GET") => {
    const timeout = AbortSignal.timeout(method === "POST" ? 30000 : 60000);
    try {
      const response = await fetch(
        id ? `${remote.url}/${id}` : remote.url + "/",
        {
          method,
          headers,
          redirect: "error",
          signal: AbortSignal.any([stop, timeout]),
          ...(method === "POST"
            ? { body: JSON.stringify({ lines, voice, first, takes, seed }) }
            : {}),
        },
      );
      if (response.status === 202 && method === "GET") return undefined;
      if (response.status !== 200)
        throw failure(`could not speak (HTTP ${response.status})`);
      if (!response.body) throw invalid();
      const chunks: Uint8Array[] = [];
      let size = 0;
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > (method === "POST" ? 1024 : 50000000)) throw invalid();
        chunks.push(chunk);
      }
      try {
        const data: unknown = JSON.parse(Buffer.concat(chunks).toString());
        if (!data || typeof data !== "object") throw invalid();
        return data as Record<string, unknown>;
      } catch {
        throw invalid();
      }
    } catch (error) {
      if (error instanceof JobFailure) throw error;
      if (timeout.aborted) throw failure("timed out", true);
      throw failure("could not be reached");
    }
  };
  try {
    const start = await request("POST");
    if (typeof start?.id !== "string" || !/^[a-f0-9]{32}$/.test(start.id))
      throw invalid();
    id = start.id;
    for (;;) {
      await sleep(pollMs, undefined, { signal: stop });
      const result = await request("GET");
      if (!result) continue;
      const { files, seconds, chip, wait } = result;
      if (
        !files ||
        typeof files !== "object" ||
        Object.keys(files).length !== lines.length * takes ||
        (chip !== "L4" && chip !== "A10") ||
        typeof seconds !== "number" ||
        !(seconds > 0 && seconds <= 420) ||
        typeof wait !== "number" ||
        !(wait >= 0 && wait <= 600)
      )
        throw invalid();
      // Queue includes container startup. Estimate GPU, 8 GiB and one CPU core.
      const usd =
        seconds *
        ((chip === "L4" ? 0.000206 : 0.000275) + 8 * 0.00000222 + 0.0000131);

      const dir = join(cwd, "takes");
      await mkdir(dir, { recursive: true });
      for (const { line } of lines) {
        for (let t = first; t < first + takes; t++) {
          const name = `${String(line).padStart(2, "0")}-${t}.wav`;
          await writeFile(
            join(dir, name),
            wav((files as Record<string, unknown>)[name]),
          );
        }
      }
      jsonLog("info", "Aiden on Modal", { chip, seconds, wait, usd, first });
      return;
    }
  } catch (error) {
    if (id)
      await fetch(`${remote.url}/${id}`, {
        method: "DELETE",
        headers,
        redirect: "error",
        signal: AbortSignal.timeout(5000),
      }).catch(() => {});
    if (signal.aborted) throw failure("was cancelled");
    if (deadline.aborted) throw failure("timed out", true);
    throw error;
  }
}
