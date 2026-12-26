import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Exec } from "@media/agents";
import {
  FINAL_SPEC,
  levelOver,
  type CaptionWord,
  type HeardSound,
} from "@media/schema";
import { measureTake } from "./measure.js";
import { runTool } from "./tools.js";

const TIMEOUT_MS = 3 * 60 * 1000;
const { sampleRate: RATE, channels: CHANNELS } = FINAL_SPEC;
/** Room for a sound on top of the voice; the gain at the end brings the whole back up. */
const HEADROOM = 0.5;
/** The level under the voice is worked out this often. */
const STEP = RATE / 100;
/** Under the peak of TRD §8, with some room for the AAC encoder. */
const LIMITER = "alimiter=limit=0.84:level=0:attack=3:release=60";
/** Closer than this to the target, the voice's own loudness stands. */
const CLOSE_LU = 0.3;

/** A file of the job's folder as samples, left and right in turn. */
export async function decodeSamples(
  exec: Exec,
  cwd: string,
  file: string,
): Promise<Float32Array> {
  const raw = `${file}.f32`;
  await runTool(
    exec,
    "ffmpeg",
    [
      ...["-hide_banner", "-loglevel", "error", "-y"],
      ...["-protocol_whitelist", "file", "-i", file],
      ...["-ac", String(CHANNELS), "-ar", String(RATE), "-f", "f32le", raw],
    ],
    { cwd, timeoutMs: TIMEOUT_MS },
  );
  const bytes = await readFile(join(cwd, raw));
  return new Float32Array(
    bytes.buffer.slice(
      bytes.byteOffset,
      bytes.byteOffset + bytes.byteLength - (bytes.byteLength % 4),
    ),
  );
}

/** What the film's sound is made of, each at its own level (V12-46). */
export interface Tracks {
  voice: Float32Array;
  effects: { sound: HeardSound; samples: Float32Array }[];
}

/** Adds the sounds to the voice, each at its moment and level, lower while the voice speaks. */
export function mixed(
  voice: Float32Array,
  sounds: readonly { sound: HeardSound; samples: Float32Array }[],
  words: readonly CaptionWord[],
): Float32Array {
  const track = voice.map((v) => v * HEADROOM);
  const levelOf = levelOver(words);
  for (const { sound, samples: x } of sounds) {
    const first = Math.round((sound.startMs * RATE) / 1000);
    const length = Math.floor(x.length / CHANNELS);
    let level = 0;
    for (let i = Math.max(0, -first); i < length; i += 1) {
      const at = first + i;
      if (at * CHANNELS >= track.length) break;
      if (i % STEP === 0 || level === 0)
        level = HEADROOM * levelOf(sound, (at * 1000) / RATE);
      for (let c = 0; c < CHANNELS; c += 1)
        track[at * CHANNELS + c]! += x[i * CHANNELS + c]! * level;
    }
  }
  return track;
}

/**
 * The sound of the final film: the voice's take and the preview's effects
 * (FR-SD-3), in one WAV at the loudness and the peak of TRD §8.
 */
export async function mixTrack(
  exec: Exec,
  cwd: string,
  {
    voice,
    sounds,
    words,
    output,
  }: {
    /** Bare names of files in the job's folder. */
    voice: string;
    sounds: readonly { sound: HeardSound; file: string }[];
    words: readonly CaptionWord[];
    output: string;
  },
): Promise<Tracks> {
  const [take, ...effects] = await Promise.all(
    [voice, ...sounds.map((s) => s.file)].map((f) =>
      decodeSamples(exec, cwd, f),
    ),
  );
  const tracks: Tracks = {
    voice: take!,
    effects: sounds.map(({ sound }, i) => ({ sound, samples: effects[i]! })),
  };
  const track = mixed(tracks.voice, tracks.effects, words);
  await writeFile(
    join(cwd, "mix.f32"),
    new Uint8Array(track.buffer, track.byteOffset, track.byteLength),
  );
  const ffmpeg = (from: string[], filters: string[], to: string) =>
    runTool(
      exec,
      "ffmpeg",
      [
        ...["-hide_banner", "-loglevel", "error", "-y", ...from, ...filters],
        ...["-ar", String(RATE), "-ac", String(CHANNELS)],
        ...["-c:a", "pcm_s24le", to],
      ],
      { cwd, timeoutMs: TIMEOUT_MS },
    );
  const pcm = ["-f", "f32le", "-ar", String(RATE), "-ac", String(CHANNELS)];
  await ffmpeg([...pcm, "-i", "mix.f32"], [], output);
  // The limiter takes back some of the gain: twice is enough.
  for (let round = 0; round < 2; round += 1) {
    const { integratedLufs } = await measureTake(exec, cwd, output);
    const gain = FINAL_SPEC.integratedLufs - integratedLufs;
    if (Math.abs(gain) <= CLOSE_LU) break;
    await ffmpeg(
      ["-i", output],
      ["-af", `volume=${gain.toFixed(1)}dB,${LIMITER}`],
      "louder.wav",
    );
    await rename(join(cwd, "louder.wav"), join(cwd, output));
  }
  return tracks;
}
