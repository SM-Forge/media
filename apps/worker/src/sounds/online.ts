import { open } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { KnownLicence, SoundAbout } from "@media/schema";
import { freeLicence } from "../visuals/licences.js";
import { VisualProblem } from "../visuals/problem.js";
import { commonsFiles } from "../visuals/sources.js";
import type { PublicWeb } from "../visuals/web.js";
import type { Candidate, Download, SoundLibrary } from "./library.js";
import type { Moment } from "./moments.js";

// FR-SD-5: a sound the library lacks, looked for on Wikimedia Commons, within
// the owner's limits (AGENTS.md): public addresses only, sound files only, a
// size limit, and a licence the source states. Its search is often too busy:
// a moment then stays silent, and the preview never waits long for it.

/** For all the moments of a video. */
const ONLINE_TIMEOUT_MS = 2 * 60 * 1000;
const MOST_MOMENTS = 4;
/** Files downloaded for one moment. */
const FILES = 8;
const RESULTS = 30;
/** Between two requests: the source is free, and asks not to be hurried. */
const PAUSE_MS = 1_000;

export const SOUND_LIMITS = {
  maxBytes: 15 * 1024 * 1024,
  timeoutMs: 30_000,
  types: /^(audio\/|application\/ogg|application\/octet-stream)/,
  otherwise: "the file is not a sound",
} as const;
/** Longer is a piece of music or a talk. */
const MOST_SECONDS = 60;
/** Commons also holds scores to be played (MIDI), which are not recordings. */
const RECORDING = /^(audio\/(x-)?(wav|flac|ogg|mpeg|mp3)|application\/ogg)$/;
/** Words read aloud, by the hundred thousand. */
const SPOKEN = /^LL-Q\d|pronunciation|^[A-Z][a-z]{1,2}-[a-z]{2}-|\bspoken\b/;

/** A free licence as the library names it; undefined for one it does not know. */
export function libraryLicence(code: string): KnownLicence | undefined {
  const name = freeLicence(code)?.name;
  if (name === "CC0") return "CC0-1.0";
  if (name === "Public domain") return "public-domain";
  const version = name && /^CC BY ([34]\.0)\b/.exec(name)?.[1];
  return version ? (`CC-BY-${version}` as KnownLicence) : undefined;
}

/** Whether a file starts as a recording does; what the site calls it does not count. */
function isRecording(head: Buffer): boolean {
  const text = head.toString("latin1");
  return (
    text.startsWith("OggS") ||
    text.startsWith("fLaC") ||
    text.startsWith("ID3") ||
    (text.startsWith("RIFF") && text.startsWith("WAVE", 8)) ||
    // MPEG audio without a tag: a frame starts with eleven bits set.
    (head[0] === 0xff && (head[1]! & 0xe6) === 0xe2)
  );
}

interface Found {
  about: SoundAbout;
  /** The file itself. */
  address: string;
}

/** What a search answers, as sounds that may be used: free, short, not too large, and not words. */
export function usable(answer: unknown): Found[] {
  return commonsFiles(answer)
    .sort((a, b) => a.rank - b.rank)
    .flatMap((f) => {
      const licence = f.licences.map(libraryLicence).find(Boolean);
      const title = f.title
        .replace(/^File:/, "")
        .replace(/\.\w+$/, "")
        .replaceAll("_", " ")
        .trim();
      const owed = licence?.startsWith("CC-BY") ?? false;
      if (
        !licence ||
        // A licence that asks for a name, and no name to give.
        (owed && !f.credit) ||
        !title ||
        SPOKEN.test(title) ||
        !RECORDING.test(f.mime) ||
        !(f.seconds > 0 && f.seconds <= MOST_SECONDS) ||
        !(f.bytes > 0 && f.bytes <= SOUND_LIMITS.maxBytes)
      )
        return [];
      return [
        {
          about: {
            sound: `commons-${f.id}`,
            title: title.slice(0, 160),
            collection: f.credit ?? "Wikimedia Commons",
            source: "Wikimedia Commons",
            licence,
            credit: f.credit,
            page: f.page,
          },
          address: f.address,
        },
      ];
    });
}

/**
 * Every word, in the title of the file. The search of the whole page is nearly
 * always too busy to answer; that of the titles is not (2026-12-25: 0 of 12
 * against 4 of 4).
 */
const inTitle = (words: string) =>
  (words.match(/[\p{L}\p{N}]+/gu) ?? []).map((w) => `intitle:${w}`).join(" ");

const searchAddress = (title: string) =>
  `https://commons.wikimedia.org/w/api.php?${new URLSearchParams({
    action: "query",
    format: "json",
    formatversion: "2",
    generator: "search",
    gsrnamespace: "6",
    gsrlimit: String(RESULTS),
    gsrsearch: `${inTitle(title)} filetype:audio`,
    prop: "imageinfo",
    iiprop: "url|mime|size|extmetadata",
  })}`;

/** Downloads one sound into the job's folder; its bare name. */
async function download(
  web: PublicWeb,
  { about, address }: Found,
  cwd: string,
  signal: AbortSignal,
): Promise<string> {
  const file = `${about.sound}.raw`;
  await web.save(address, join(cwd, file), SOUND_LIMITS, signal);
  const handle = await open(join(cwd, file), "r");
  const head = Buffer.alloc(16);
  try {
    await handle.read(head, 0, head.length, 0);
  } finally {
    await handle.close();
  }
  if (!isRecording(head)) throw new VisualProblem(SOUND_LIMITS.otherwise);
  return file;
}

/** What the search did, for the worker's log. */
export interface OnlineReport {
  moments: number;
  downloaded: number;
  proposed: number;
  /** Why files were left out, or why it stopped. */
  problems: string[];
}

export interface OnlineTools {
  web: PublicWeb;
  /** Tests only: no waiting. */
  pauseMs?: number;
  say?: (report: OnlineReport) => void;
}

/**
 * Sounds for the moments nothing in the library fits: searched, downloaded and
 * heard. Whatever goes wrong only means fewer proposals; a cancelled job stops.
 */
export async function onlineSounds(
  { web, pauseMs = PAUSE_MS, say }: OnlineTools,
  library: Pick<SoundLibrary, "add">,
  moments: readonly Moment[],
  /** Never proposed: the banned ones and those of the last videos. */
  without: readonly string[],
  cwd: string,
  cancelled: AbortSignal,
): Promise<Record<string, Candidate[]>> {
  const signal = AbortSignal.any([
    cancelled,
    AbortSignal.timeout(ONLINE_TIMEOUT_MS),
  ]);
  const problems: string[] = [];
  const told = (error: unknown) =>
    error instanceof VisualProblem
      ? error.message
      : signal.aborted
        ? "there was no time left"
        : "the source could not be reached";
  const files = new Map<string, Download>();
  const wanted: { moment: Moment; sounds: string[] }[] = [];

  const search = async (moment: Moment) => {
    const found = new Map<string, Found>();
    for (const title of moment.titles ?? []) {
      await sleep(pauseMs, undefined, { signal });
      for (const f of usable(await web.json(searchAddress(title), signal)))
        if (!without.includes(f.about.sound)) found.set(f.about.sound, f);
      if (found.size >= FILES) break;
    }
    const sounds: string[] = [];
    wanted.push({ moment, sounds });
    for (const f of [...found.values()].slice(0, FILES)) {
      if (!files.has(f.about.sound))
        try {
          await sleep(pauseMs, undefined, { signal });
          const file = await download(web, f, cwd, signal);
          files.set(f.about.sound, { ...f.about, file });
        } catch (error) {
          signal.throwIfAborted();
          problems.push(told(error));
          continue;
        }
      sounds.push(f.about.sound);
    }
  };
  try {
    for (const moment of moments.slice(0, MOST_MOMENTS)) await search(moment);
  } catch (error) {
    // A source that is too busy for one moment is too busy for the next.
    cancelled.throwIfAborted();
    problems.push(told(error));
  }

  let found: Record<string, Candidate[]> = {};
  if (files.size > 0)
    try {
      const added = await library.add(
        wanted.map(({ moment: { id, hear, names }, sounds }) => ({
          ...{ id, hear, names, sounds },
        })),
        [...files.values()],
      );
      found = added.found;
      problems.push(...Object.values(added.refused));
    } catch {
      cancelled.throwIfAborted();
      problems.push("the downloads could not be heard");
    }
  say?.({
    moments: moments.length,
    downloaded: files.size,
    proposed: Object.values(found).flat().length,
    problems,
  });
  return found;
}
