import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Exec } from "@media/agents";
import { MouthCue } from "@media/schema";
import { JobFailure } from "../handlers.js";
import type { Silence } from "./measure.js";
import { runTool } from "./tools.js";

/** Rhubarb reads a 60 s take in a few seconds; the bound leaves room on a busy CPU. */
const RHUBARB_TIMEOUT_MS = 3 * 60 * 1000;

/**
 * Rhubarb Lip Sync on the polished take (FR-AV-1, V11-02b): its nine mouth
 * shapes over time, in ms. `-r phonetic` reads sounds, not English words, so
 * French takes work too.
 */
export async function lipSync(
  exec: Exec,
  cwd: string,
  take: string,
): Promise<MouthCue[]> {
  await runTool(
    exec,
    "rhubarb",
    ["-r", "phonetic", "-f", "json", "-q", "-o", "cues.json", take],
    { cwd, timeoutMs: RHUBARB_TIMEOUT_MS },
  );
  return leadCues(
    parseRhubarb(await readFile(join(cwd, "cues.json"), "utf8")),
    LIP_LEAD_MS,
  );
}

/**
 * T3 (V11-02b): Rhubarb closes the mouth 20–45 ms after the sound stops. A
 * picture late on its sound is what viewers notice (from about 45 ms), while
 * a picture early by up to about 125 ms is not (ITU-R BT.1359). So every cue
 * moves one frame earlier: closings land on time, openings lead a little.
 */
export const LIP_LEAD_MS = 33;

/** The cues `ms` earlier; the first one still starts at 0, and none is left empty. */
export function leadCues(cues: readonly MouthCue[], ms: number): MouthCue[] {
  return cues.flatMap((c, i) => {
    const startMs = i === 0 ? 0 : Math.max(0, c.startMs - ms);
    const endMs = c.endMs - ms;
    return endMs > startMs ? [{ ...c, startMs, endMs }] : [];
  });
}

/**
 * T3 (V11-02b): Rhubarb leaves the mouth open in about one clear pause out of
 * four. The take's measured silences fix that: in a pause of at least
 * `minMs`, the mouth rests (X) from the moment the sound stops until
 * `openLeadMs` before it starts again.
 */
export const REST_MIN_MS = 250;
export const REST_OPEN_LEAD_MS = 66;

export function restInPauses(
  cues: readonly MouthCue[],
  silences: readonly Silence[],
  { minMs = REST_MIN_MS, openLeadMs = REST_OPEN_LEAD_MS } = {},
): MouthCue[] {
  const rests = silences.flatMap((s) =>
    s.endMs - s.startMs >= minMs && s.endMs - openLeadMs > s.startMs
      ? [{ startMs: s.startMs, endMs: s.endMs - openLeadMs }]
      : [],
  );
  if (rests.length === 0) return [...cues];
  const pieces: MouthCue[] = rests.map((r) => ({ ...r, shape: "X" }));
  for (const cue of cues) {
    let from = cue.startMs;
    for (const r of rests) {
      if (r.endMs <= from || r.startMs >= cue.endMs) continue;
      if (r.startMs > from)
        pieces.push({ ...cue, startMs: from, endMs: r.startMs });
      from = Math.max(from, r.endMs);
    }
    if (from < cue.endMs) pieces.push({ ...cue, startMs: from });
  }
  pieces.sort((a, b) => a.startMs - b.startMs);
  const merged: MouthCue[] = [];
  for (const p of pieces) {
    const last = merged.at(-1);
    if (last && last.shape === p.shape && last.endMs === p.startMs)
      last.endMs = p.endMs;
    else merged.push({ ...p });
  }
  return merged;
}

/** Rhubarb's JSON (`mouthCues`, in seconds) as cues in ms; a broken answer fails the job. */
export function parseRhubarb(json: string): MouthCue[] {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new JobFailure("error", "rhubarb wrote no JSON");
  }
  const list = (raw as { mouthCues?: unknown }).mouthCues;
  if (!Array.isArray(list))
    throw new JobFailure("error", "rhubarb's answer has no mouthCues");
  const cues: MouthCue[] = [];
  for (const item of list as {
    start?: unknown;
    end?: unknown;
    value?: unknown;
  }[]) {
    const cue = MouthCue.safeParse({
      startMs: Math.round(Number(item.start) * 1000),
      endMs: Math.round(Number(item.end) * 1000),
      shape: item.value,
    });
    // Rounding can make a cue shorter than 1 ms: it is dropped, not refused.
    if (cue.success) cues.push(cue.data);
    else if (!(Number(item.end) - Number(item.start) < 0.001))
      throw new JobFailure(
        "error",
        `rhubarb gave an unexpected cue: ${JSON.stringify(item).slice(0, 120)}`,
      );
  }
  return cues;
}
