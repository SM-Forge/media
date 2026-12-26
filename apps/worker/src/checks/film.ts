import type { Exec } from "@media/agents";
import type { TextSample } from "@media/scenes";
import {
  FilmCheck,
  MAX_FINDINGS,
  type CaptionWord,
  type FilmChecks,
  type FilmFinding,
  type Language,
} from "@media/schema";
import type { Tracks } from "../audio/mix.js";
import { transcript } from "../audio/words.js";
import { pictureFindings } from "./picture.js";
import { soundFindings } from "./sound.js";
import { textFindings } from "./texts.js";
import { wordFindings } from "./words.js";

export interface Film {
  /** Its file in the job's folder. */
  file: string;
  words: readonly CaptionWord[];
  language: Language;
  tracks: Tracks;
  /** What the render said was on screen, in order. */
  texts: readonly TextSample[];
}

/**
 * What a viewer would notice in the finished film (FR-RD-4). A check that
 * cannot run is missing from the answer, and `unable` is told why: it never
 * costs a film that is good.
 */
export async function checkFilm(
  exec: Exec,
  cwd: string,
  film: Film,
  {
    whisperModel,
    signal,
    unable,
  }: {
    whisperModel: string | undefined;
    signal: AbortSignal;
    unable: (check: FilmCheck, why: string) => void;
  },
): Promise<FilmChecks> {
  const checks: Record<FilmCheck, () => Promise<FilmFinding[]>> = {
    words: async () => {
      if (!whisperModel) throw new Error("WHISPER_MODEL is not set");
      const { language } = film;
      const heard = await transcript(exec, cwd, film.file, {
        model: whisperModel,
        language,
      });
      return wordFindings(film.words, heard.words, language);
    },
    picture: () => pictureFindings(exec, cwd, film.file),
    text: () => textFindings(exec, cwd, film.file, film.texts),
    sound: async () => soundFindings(film.tracks, film.words),
  };
  const done: FilmChecks = { ran: [], findings: [] };
  for (const check of FilmCheck.options)
    try {
      const found = await checks[check]();
      done.ran.push(check);
      done.findings.push(...found.slice(0, MAX_FINDINGS));
    } catch (error) {
      signal.throwIfAborted();
      unable(check, error instanceof Error ? error.message : String(error));
    }
  done.findings.sort((a, b) => a.atMs - b.atMs);
  return done;
}
