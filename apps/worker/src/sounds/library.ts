import { access, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Exec } from "@media/agents";
import { SoundChoice, SoundId, type SoundAbout } from "@media/schema";
import { z } from "zod";
import { runTool } from "../audio/tools.js";
import { LastingFailure } from "../handlers.js";
import { inLine } from "../in-line.js";

/** The uv project that hears and cuts sounds, shipped with the worker (V12-31). */
export const SOUNDS_PROJECT = fileURLToPath(
  new URL("../../sounds/", import.meta.url),
);
const TIMEOUT_MS = 5 * 60 * 1000;
/** What `sounds.py` exits with when the library or its model was never installed. */
export const NOT_INSTALLED = 3;

export interface SoundTools {
  exec: Exec;
  /** The uv project; the worker's own by default. */
  project?: string;
  /** The library's folder, as `library.py` finds it. */
  folder?: string;
}

/** A sound the library proposes for a moment. */
export const Candidate = SoundChoice.pick({
  sound: true,
  title: true,
  collection: true,
  source: true,
  licence: true,
  credit: true,
  page: true,
}).extend({
  /** The ear proposed it, or its title did. */
  by: z.enum(["ear", "title"]),
  /** Where in the recording it was heard, in seconds. */
  at: z.number().min(0),
  /** The length of the recording. */
  seconds: z.number().min(0),
});
export type Candidate = z.infer<typeof Candidate>;

/** A sound found online, downloaded into the job's folder. */
export interface Download extends SoundAbout {
  /** A bare name. */
  file: string;
}

/** `hit`: one event, whose attack falls on the moment. `stretch`: a sound that goes on, from the moment. */
export type SoundShape = "hit" | "stretch";

export interface Cut {
  /** The file to write, a bare name. */
  file: string;
  sound: string;
  at: number;
  shape: SoundShape;
  maxMs: number;
  /** When the closing sound reaches its peak, from the start of the cut. */
  peakMs?: number;
}
const Made = z.record(
  z.string(),
  z.object({
    durationMs: z.number().int().positive(),
    leadMs: z.number().int().min(0),
  }),
);
export type Made = z.infer<typeof Made>;

const Added = z.object({
  found: z.record(z.string(), z.array(Candidate)),
  /** Why, by sound. */
  refused: z.record(z.string(), z.string()),
});
export type Added = z.infer<typeof Added>;

interface Shared {
  line: ReturnType<typeof inLine>;
  /** The downloads each running job may still choose. */
  downloads: Map<object, ReadonlySet<string>>;
}
/**
 * What the running jobs share, by library folder. Previews of two channels run
 * side by side, and `add` and `settle` write and delete files that the other
 * commands read: so one command runs at a time.
 */
const libraries = new Map<string, Shared>();

/** The worker's sound library, for one job; `done` ends its use. */
export function soundLibrary(
  {
    exec,
    project = SOUNDS_PROJECT,
    folder = process.env.SOUND_LIBRARY || join(homedir(), "media-sounds"),
  }: SoundTools,
  cwd: string,
) {
  const shared = libraries.get(folder) ?? {
    line: inLine(),
    downloads: new Map(),
  };
  libraries.set(folder, shared);
  const me = {};
  const ask = (what: string, given: unknown) =>
    shared.line(() => run(what, given));
  const run = async (what: string, given: unknown) => {
    const [asked, answer] = [`${what}-ask.json`, `${what}-answer.json`];
    await writeFile(join(cwd, asked), JSON.stringify(given));
    await runTool(
      exec,
      "uv",
      [
        ...["run", "--frozen", "--no-build", "--quiet", "--project", project],
        ...["python", join(project, "sounds.py"), what, asked, answer],
      ],
      { cwd, timeoutMs: TIMEOUT_MS, notInstalled: NOT_INSTALLED },
    );
    return JSON.parse(await readFile(join(cwd, answer), "utf8")) as unknown;
  };
  return {
    /** Fails when the library was never installed, before an agent works for nothing. */
    ready: (): Promise<void> =>
      access(join(folder, "sounds.json")).catch(() => {
        throw new LastingFailure(
          "worker_setup",
          "the sound library is not installed (apps/worker/sounds/install.py)",
        );
      }),
    /** For each moment, the sounds that may fit: by ear, then by title. A `kept` one that is close is always among them. */
    find: async (
      moments: readonly { id: string; hear: string; names: string[] }[],
      {
        without,
        kept,
      }: { without: readonly string[]; kept: readonly string[] },
    ): Promise<Record<string, Candidate[]>> =>
      z
        .record(z.string(), z.array(Candidate))
        .parse(await ask("find", { moments, without, kept })),
    /** What the library knows of these sounds; one it does not have is left out. */
    about: async (
      sounds: readonly string[],
    ): Promise<Record<string, Candidate>> =>
      z.record(z.string(), Candidate).parse(await ask("about", sounds)),
    /** Cuts sounds to their moments, each into its own file of the job's folder. */
    cut: async (cuts: readonly Cut[]): Promise<Made> =>
      cuts.length === 0 ? {} : Made.parse(await ask("cut", cuts)),
    /** Hears what was downloaded, and proposes what fits its moment; the rest is refused. */
    add: async (
      moments: readonly {
        id: string;
        hear: string;
        names: string[];
        sounds: string[];
      }[],
      sounds: readonly Download[],
    ): Promise<Added> => {
      const before = shared.downloads.get(me) ?? [];
      shared.downloads.set(
        me,
        new Set([...before, ...sounds.map((s) => s.sound)]),
      );
      return Added.parse(await ask("add", { moments, sounds }));
    },
    /** Of the sounds found online, keeps the approved ones and deletes the banned, the unused and the old ones. */
    settle: async ({
      unused,
      ...known
    }: Record<
      "kept" | "banned" | "unused",
      readonly string[]
    >): Promise<void> => {
      // Another job found the same sound and may have chosen it.
      const theirs = [...shared.downloads]
        .filter(([job]) => job !== me)
        .flatMap(([, sounds]) => [...sounds]);
      await ask("settle", {
        ...known,
        unused: unused.filter((sound) => !theirs.includes(sound)),
      });
    },
    done: (): void => void shared.downloads.delete(me),
    /** The small sounds of movements, by family. */
    movement: async (): Promise<Record<MovementKind, string[]>> =>
      Movement.parse(
        JSON.parse(await readFile(join(project, "movement.json"), "utf8")),
      ),
  };
}
export type SoundLibrary = ReturnType<typeof soundLibrary>;

export const MOVEMENT_KINDS = ["whip", "zoom", "slide", "land"] as const;
export type MovementKind = (typeof MOVEMENT_KINDS)[number];
const Movement = z.record(z.enum(MOVEMENT_KINDS), z.array(SoundId).min(1));
