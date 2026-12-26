import type { Exec } from "@media/agents";
import { spokenMs, type CaptionWord, type Language } from "@media/schema";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { JobFailure } from "../handlers.js";
import type { Silence } from "./measure.js";
import { runTool } from "./tools.js";

const TRANSCRIBE_TIMEOUT_MS = 5 * 60 * 1000;

interface Segment {
  text: string;
  offsets: { from: number; to: number };
}

const isSegment = (s: unknown): s is Segment => {
  const seg = s as Partial<Segment> | null;
  return (
    typeof seg?.text === "string" &&
    typeof seg.offsets?.from === "number" &&
    typeof seg.offsets.to === "number"
  );
};

/** The segments of what `whisper-cli -oj` writes; with `-ml 1 -sow` each segment is one word. */
function segments(json: unknown): Segment[] {
  const list = (json as { transcription?: unknown } | null)?.transcription;
  if (!Array.isArray(list) || !list.every(isSegment))
    throw new JobFailure("error", "whisper.cpp wrote an unexpected JSON file");
  return list;
}

type TimedWord = Omit<CaptionWord, "highlight">;

const hasLetters = (s: string) => /[\p{L}\p{N}]/u.test(s);
const normalise = (s: string) =>
  s.toLocaleLowerCase().replaceAll(/[^\p{L}\p{N}]/gu, "");

/** One word per segment; a segment of punctuation only joins the word before it. */
export function whisperWords(json: unknown): TimedWord[] {
  const words: TimedWord[] = [];
  for (const segment of segments(json)) {
    const text = segment.text.trim();
    if (!text) continue;
    const previous = words.at(-1);
    if (!hasLetters(text)) {
      if (previous) {
        previous.text += text;
        previous.endMs = Math.max(previous.endMs, segment.offsets.to);
      }
      continue;
    }
    words.push({
      text,
      startMs: segment.offsets.from,
      endMs: segment.offsets.to,
    });
  }
  return words;
}

/** How far ahead in the script a heard word is looked for. */
const LOOKAHEAD = 4;

/** Where `key` is in the next few script words from `cursor`, or -1. */
function find(tokens: string[], cursor: number, key: string): number {
  const end = Math.min(tokens.length, cursor + LOOKAHEAD);
  for (let j = cursor; j < end; j += 1)
    if (normalise(tokens[j]!) === key) return j;
  return -1;
}

/** Gives `words` the time from `startMs` to `endMs`, in proportion to their length. */
function spread(words: string[], startMs: number, endMs: number): TimedWord[] {
  const total = words.reduce((n, w) => n + w.length, 0);
  let at = startMs;
  return words.map((text) => {
    const from = at;
    at += ((endMs - startMs) * text.length) / total;
    return { text, startMs: Math.round(from), endMs: Math.round(at) };
  });
}

/**
 * Captions are the script's words, timed by what whisper heard (FR-VO-5).
 * The voice only ever reads the script, so whisper's own text is never
 * shown: it writes "Git" for "git", drops commas, and merges English terms
 * read by a French voice ("gstatus"). A heard word that matches one of the
 * next script words anchors it; the script words between two anchors share
 * the time of the heard words between them, in proportion to their length;
 * heard words with no script word between anchors are dropped. Times are
 * made monotonic and kept inside the take.
 */
export function alignToScript(
  heard: TimedWord[],
  script: string,
  durationMs: number,
): CaptionWord[] {
  const tokens = script.split(/\s+/).filter(Boolean);
  const anchors: [number, number][] = [];
  let cursor = 0;
  heard.forEach((word, i) => {
    const j = find(tokens, cursor, normalise(word.text));
    if (j >= 0) {
      anchors.push([i, j]);
      cursor = j + 1;
    }
  });
  anchors.push([heard.length, tokens.length]);
  const timed: TimedWord[] = [];
  let [lastI, lastJ] = [-1, -1];
  for (const [i, j] of anchors) {
    const between = heard.slice(lastI + 1, i);
    const words = tokens.slice(lastJ + 1, j);
    if (words.length > 0) {
      const startMs = between[0]?.startMs ?? timed.at(-1)?.endMs ?? 0;
      const endMs = between.at(-1)?.endMs ?? heard[i]?.startMs ?? durationMs;
      timed.push(...spread(words, startMs, Math.max(startMs, endMs)));
    }
    const anchor = heard[i];
    if (anchor) timed.push({ ...anchor, text: tokens[j]! });
    [lastI, lastJ] = [i, j];
  }
  let previousEnd = 0;
  return timed.map((word) => {
    const startMs = Math.min(Math.max(word.startMs, previousEnd), durationMs);
    const endMs = Math.min(Math.max(word.endMs, startMs), durationMs);
    previousEnd = endMs;
    return { text: word.text, startMs, endMs, highlight: false };
  });
}

/** Shorter silences are breaths inside a phrase: whisper's times are good enough there. */
const CLEAR_MS = 300;
/** A word this close to the end of a silence may be the one after it. */
const NEAR_MS = 150;
const PHRASE_END = /[.,?!:;…]["»”’)]*$/;
const SENTENCE_END = /[.?!…]["»”’)]*$/;

/** Which word is the last one before the silence, or -1 when there is nothing to put right. */
function lastBefore(
  words: readonly TimedWord[],
  { startMs: from, endMs: to }: Silence,
): number {
  const inside = [...words.keys()].filter(
    (i) => words[i]!.endMs > from && words[i]!.startMs < to,
  );
  // People pause where a phrase ends, so its last word says where it is.
  const ends = inside.filter((i) => PHRASE_END.test(words[i]!.text));
  if (ends.length > 1 && words[ends.at(-1)!]!.startMs > to - NEAR_MS)
    ends.pop();
  // V12-43: the pause is after "there.", not after the "Okay," heard in it.
  const sentence = ends.findLast((i) => SENTENCE_END.test(words[i]!.text));
  const said = ends.findLast((i) => words[i]!.startMs < from);
  return (
    (sentence === undefined ? undefined : Math.max(sentence, said ?? -1)) ??
    ends.at(-1) ??
    inside.findLast((i) => words[i]!.startMs < from || words[i]!.endMs <= to) ??
    // Only the word after it was heard too early.
    (inside[0] ?? 0) - 1
  );
}

/**
 * Nobody speaks in a silence (V12-35). Whisper stretches the last words of a
 * phrase into the pause after it: a caption came up to 1.3 s late, in the
 * middle of the silence. The words before a measured silence end where it
 * starts, sharing the time they were really said in, and the next one starts
 * where it ends.
 */
export function outOfSilences(
  words: readonly CaptionWord[],
  silences: readonly Silence[],
): CaptionWord[] {
  const timed = words.map((w) => ({ ...w }));
  let settled = 0;
  for (const silence of silences) {
    const { startMs: from, endMs: to } = silence;
    const last = to - from < CLEAR_MS ? -1 : lastBefore(timed, silence);
    if (last < settled) continue;
    let first = last;
    let need = spokenMs(timed[last]!.text);
    const { startMs, endMs } = timed[last]!;
    if (endMs > from && from - startMs < need / 2) {
      // Back to a word that leaves all of them the time to be said.
      while (first > settled && from - timed[first]!.startMs < need)
        need += spokenMs(timed[--first]!.text);
      const phrase = timed.slice(first, last + 1).map((w) => w.text);
      const start = Math.min(timed[first]!.startMs, from);
      for (const [k, w] of spread(phrase, start, from).entries())
        Object.assign(timed[first + k]!, w);
    } else timed[last]!.endMs = Math.min(endMs, from);
    settled = last + 1;
    // The words heard in the silence are said after it, up to the first one heard past it.
    const past = timed.findIndex((w, i) => i >= settled && w.endMs > to);
    const after = timed.slice(settled, past < 0 ? undefined : past + 1);
    if (!after[0] || after[0].startMs >= to) continue;
    const said = spread(
      after.map((w) => w.text),
      to,
      Math.max(after.at(-1)!.endMs, to),
    );
    for (const [k, w] of said.entries()) Object.assign(after[k]!, w);
  }
  return timed;
}

/**
 * Word-level timestamps (PRD FR-VO-5) with whisper.cpp: the take is
 * resampled to 16 kHz, then transcribed one word per segment in the
 * channel's language.
 */
export async function transcribe(
  exec: Exec,
  cwd: string,
  take: string,
  options: { model: string; language: Language },
): Promise<TimedWord[]> {
  const { words } = await transcript(exec, cwd, take, options);
  if (words.length === 0)
    throw new JobFailure(
      "invalid_output",
      "whisper.cpp heard no words in the take",
    );
  return words;
}

/**
 * Every word whisper.cpp hears in a file, with its timing, and the language
 * it heard (`auto` detects it; FR-CH-3 references come in any language).
 */
export async function transcript(
  exec: Exec,
  cwd: string,
  file: string,
  { model, language }: { model: string; language: Language | "auto" },
): Promise<{ words: TimedWord[]; language: string | null }> {
  const opts = { cwd, timeoutMs: TRANSCRIBE_TIMEOUT_MS };
  await runTool(
    exec,
    "ffmpeg",
    [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-i",
      file,
      "-ar",
      "16000",
      "-ac",
      "1",
      "-c:a",
      "pcm_s16le",
      "whisper.wav",
    ],
    opts,
  );
  await runTool(
    exec,
    "whisper-cli",
    [
      "-m",
      model,
      "-l",
      language,
      "-f",
      "whisper.wav",
      "-ml",
      "1",
      "-sow",
      "-oj",
      "-of",
      "words",
      "-np",
    ],
    opts,
  );
  const json = JSON.parse(await readFile(join(cwd, "words.json"), "utf8")) as {
    result?: { language?: unknown };
  };
  const heard = json.result?.language;
  return {
    words: whisperWords(json),
    language: typeof heard === "string" ? heard : null,
  };
}
