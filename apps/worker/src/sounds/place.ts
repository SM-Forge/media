import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  CLOSING_SOUND,
  SOUND_LEVELS,
  type PlacedSound,
  type PreviewInput,
  type SoundChoice,
  type Storyboard,
} from "@media/schema";
import { runAgent, type RunKind, type Runners } from "../agent.js";
import type { JobContext } from "../handlers.js";
import { choicePrompt, codeOf, momentsPrompt } from "../prompts/sounds.js";
import {
  CLOSING_GAIN_DB,
  closingWindow,
  type ClosingWindow,
} from "./closing.js";
import type { Candidate, Cut, SoundLibrary } from "./library.js";
import {
  ChoiceAnswer,
  MomentsAnswer,
  mostMoments,
  readMoments,
  secondSearch,
  type Moment,
} from "./moments.js";
import { APART_MS, movements, pickMovements } from "./movement.js";
import { onlineSounds, type OnlineTools } from "./online.js";

/** Per run. */
export const SOUNDS_TIMEOUT_MS = 8 * 60 * 1000;
/** The first choice and what the owner may swap it for. */
const CHOICES = 3;
/** The tail of a sound may still ring this long under the next one. */
const TAIL_MS = 300;
/** A movement is short, whatever its recording is. */
const MOVEMENT_MS = { enters: 900, lands: 500 } as const;
const UPLOADS = 6;

/** A sound before its files are cut: the recordings that may play it. */
type Wanted = Omit<PlacedSound, "choices" | "chosen"> & {
  from: { candidate: Candidate; cut: Omit<Cut, "file"> }[];
};

type Chosen = Map<string, { why: string; candidates: Candidate[] }>;

/** The recordings the agent chose for each moment; the same one never plays twice. */
export function chosenFor(
  moments: readonly Moment[],
  found: Readonly<Record<string, readonly Candidate[]>>,
  { choices }: ChoiceAnswer,
  /** The sounds other moments have already. */
  used: readonly string[] = [],
): Chosen {
  const taken = new Set(used);
  const chosen: Chosen = new Map();
  for (const { id } of moments) {
    const answer = choices.find((c) => c.moment === id);
    const candidates = (answer?.sounds ?? [])
      .map((code) => (found[id] ?? []).find((_, i) => codeOf(id, i) === code))
      .filter((c) => c !== undefined)
      .filter((c, i, all) => all.indexOf(c) === i && !taken.has(c.sound))
      .slice(0, CHOICES);
    if (candidates.length === 0) continue;
    taken.add(candidates[0]!.sound);
    chosen.set(id, { why: answer!.why.trim().slice(0, 400), candidates });
  }
  return chosen;
}

/**
 * The sounds of the agent's moments (FR-SD-1): what to hear, then which
 * recordings. What the first search did not find is searched once more, in
 * other words, and online as well (FR-SD-5).
 */
async function momentSounds(
  runners: Runners,
  library: SoundLibrary,
  input: PreviewInput,
  storyboard: Storyboard,
  ctx: JobContext,
  closing: ClosingWindow | undefined,
  online?: OnlineTools,
): Promise<Wanted[]> {
  const ask = <T extends MomentsAnswer | ChoiceAnswer>(
    kind: RunKind,
    prompt: string,
    outputSchema: Parameters<typeof runAgent<T>>[3]["outputSchema"],
  ) =>
    runAgent<T>(runners, input.agentOrder, ctx, {
      kind,
      prompt,
      cwd: ctx.workdir,
      outputSchema,
      timeoutMs: SOUNDS_TIMEOUT_MS,
    });
  const asked = await ask(
    "sounds",
    momentsPrompt(input, storyboard, mostMoments(storyboard), closing),
    MomentsAnswer,
  );
  const moments = readMoments(asked.output, storyboard, closing);
  if (moments.length === 0) return [];
  ctx.report({ phase: "listening" });
  const chosen: Chosen = new Map();
  const downloaded: string[] = [];
  const choose = async (among: readonly Moment[], again: boolean) => {
    const without = [...input.banned, ...input.recent];
    const found = await library.find(among, {
      without,
      kept: input.kept.map((k) => k.sound),
    });
    const breath = among.find((m) => m.id === CLOSING_SOUND);
    if (breath)
      found[breath.id] = (found[breath.id] ?? []).filter(
        (c) => c.seconds - c.at >= breath.seconds,
      );
    if (again && online) {
      const more = await onlineSounds(
        online,
        library,
        among,
        without,
        ctx.workdir,
        ctx.signal,
      );
      for (const { id } of among) {
        const known = found[id] ?? [];
        found[id] = [
          ...known,
          ...(more[id] ?? []).filter(
            (m) => !known.some((k) => k.sound === m.sound),
          ),
        ];
        downloaded.push(...(more[id] ?? []).map((m) => m.sound));
      }
    }
    const offered = among.filter(
      (m) => m.id !== CLOSING_SOUND || (found[m.id]?.length ?? 0) > 0,
    );
    if (offered.length === 0) return { choices: [] };
    const { output } = await ask(
      "sound choice",
      choicePrompt(offered, found, { again, kept: input.kept }),
      ChoiceAnswer,
    );
    for (const [id, choice] of chosenFor(
      offered,
      found,
      output,
      [...chosen].flatMap(([id, c]) =>
        id === CLOSING_SOUND ? [] : [c.candidates[0]!.sound],
      ),
    ))
      chosen.set(id, choice);
    return output;
  };
  const ordinary = moments.filter((m) => m.id !== CLOSING_SOUND);
  const others = secondSearch(ordinary, await choose(moments, false));
  if (others.length > 0) await choose(others, true);
  if (downloaded.length > 0) {
    const used = [...chosen.values()].flatMap((c) =>
      c.candidates.map((s) => s.sound),
    );
    await settle(library, input, {
      unused: downloaded.filter((s) => !used.includes(s)),
    });
  }
  const placed = ordinary.flatMap((m, i): Wanted[] => {
    const choice = chosen.get(m.id);
    if (!choice) return [];
    const until = (ordinary[i + 1]?.atMs ?? Infinity) - m.atMs + TAIL_MS;
    return [
      {
        id: m.id,
        by: "moment",
        atMs: m.atMs,
        hear: others.find((o) => o.id === m.id)?.hear ?? m.hear,
        why: m.why || choice.why,
        gainDb: SOUND_LEVELS[m.level],
        ...(m.shape === "stretch" ? { goesOn: true } : {}),
        from: choice.candidates.map((candidate) => ({
          candidate,
          cut: {
            sound: candidate.sound,
            at: candidate.at,
            shape: m.shape,
            maxMs: Math.round(Math.min(m.seconds * 1000, until)),
          },
        })),
      },
    ];
  });
  const breath = moments.find((m) => m.id === CLOSING_SOUND);
  const choice = chosen.get(CLOSING_SOUND);
  if (!closing || !breath || !choice) return placed;
  const { start, before, ending, peak, end } = closing;
  const length = ({ candidate, cut }: Wanted["from"][number]) =>
    Math.min(cut.maxMs, (candidate.seconds - cut.at) * 1000);
  const running = placed.find(
    (m) =>
      m.goesOn && m.atMs <= before && m.atMs + length(m.from[0]!) >= ending,
  );
  if (running) return placed;
  const recordings = choice.candidates.filter((candidate) =>
    placed.every((m) => m.from[0]!.candidate.sound !== candidate.sound),
  );
  if (recordings.length === 0) return placed;
  const apart = placed.filter(
    (m) =>
      m.atMs >= end + APART_MS ||
      m.atMs + Math.max(...m.from.map(length)) + TAIL_MS <= start,
  );
  return [
    ...apart,
    {
      id: CLOSING_SOUND,
      by: "moment",
      atMs: start,
      hear: breath.hear,
      why: breath.why || choice.why,
      gainDb: CLOSING_GAIN_DB,
      goesOn: true,
      from: recordings.map((candidate) => ({
        candidate,
        cut: {
          sound: candidate.sound,
          at: candidate.at,
          shape: "stretch",
          maxMs: end - start,
          peakMs: peak - start,
        },
      })),
    },
  ];
}

/** What was found online stays only when the owner approved it; meanwhile, only what a preview uses. */
const settle = (
  library: SoundLibrary,
  { kept, banned }: PreviewInput,
  { unused }: { unused: readonly string[] } = { unused: [] },
) => library.settle({ kept: kept.map((k) => k.sound), banned, unused });

/** Cuts every recording to its moment and uploads it, once for all who play the same cut. */
async function made(
  library: SoundLibrary,
  wanted: readonly Wanted[],
  jobId: string,
  ctx: JobContext,
): Promise<{ sounds: PlacedSound[]; assetIds: string[] }> {
  const keyOf = ({ cut }: Wanted["from"][number]) => JSON.stringify(cut);
  const all = new Map(
    wanted.flatMap((w) => w.from).map((f) => [keyOf(f), f] as const),
  );
  const files = [...all].map(([key, from], i) => ({
    key,
    from,
    file: `sound-${i}.flac`,
  }));
  const cuts = await library.cut(
    files.map(({ from, file }) => ({ file, ...from.cut })),
  );
  ctx.report({ phase: "uploading" });
  const choices = new Map<string, SoundChoice>();
  const waiting = [...files];
  await Promise.all(
    Array.from({ length: UPLOADS }, async () => {
      for (let next = waiting.shift(); next; next = waiting.shift()) {
        ctx.signal.throwIfAborted();
        const { key, file, from } = next;
        const { sound, title, collection, source, licence, credit, page } =
          from.candidate;
        choices.set(key, {
          ...{ sound, title, collection, source, licence, credit, page },
          ...cuts[file]!,
          assetId: await upload(file, jobId, ctx),
        });
      }
    }),
  );
  return {
    sounds: wanted.map(({ from, ...w }) => ({
      ...w,
      choices: from.map((f) => choices.get(keyOf(f))!),
      chosen: 0,
    })),
    assetIds: [...choices.values()].map((c) => c.assetId),
  };
}

async function upload(
  file: string,
  jobId: string,
  { workdir, studio }: JobContext,
): Promise<string> {
  const bytes = new Uint8Array(await readFile(join(workdir, file)));
  const { assetId, uploadUrl } = await studio.createAsset({
    kind: "sound",
    bytes: bytes.byteLength,
    sha256: createHash("sha256").update(bytes).digest("hex"),
    mime: "audio/flac",
    jobId,
  });
  await studio.upload(uploadUrl, bytes, "audio/flac");
  return assetId;
}

/**
 * Every sound effect of a video (FR-SD-1, FR-SD-2): the agent's few moments
 * first, then the small sounds of what moves, where there is room.
 */
export async function placeSounds(
  runners: Runners,
  library: SoundLibrary,
  input: PreviewInput,
  storyboard: Storyboard,
  jobId: string,
  ctx: JobContext,
  online?: OnlineTools,
): Promise<{ sounds: PlacedSound[]; assetIds: string[] }> {
  await settle(library, input);
  const closing = closingWindow(input);
  const moments = await momentSounds(
    runners,
    library,
    input,
    storyboard,
    ctx,
    closing,
    online,
  );
  const moves = movements(
    storyboard,
    moments.map((m) => m.atMs),
    moments.some((m) => m.id === CLOSING_SOUND) ? closing : undefined,
  );
  const small = moves.length === 0 ? [] : await movementSounds(moves);
  return made(library, [...moments, ...small], jobId, ctx);

  async function movementSounds(
    all: ReturnType<typeof movements>,
  ): Promise<Wanted[]> {
    const sets = await library.movement();
    const picks = pickMovements(all, sets, storyboard.audio.assetId, input);
    const known = await library.about([...new Set(picks.flat())]);
    return all.flatMap((m, i): Wanted[] => {
      const from = picks[i]!.flatMap((sound) => {
        const candidate = known[sound];
        return candidate
          ? [
              {
                candidate,
                cut: {
                  sound,
                  at: 0,
                  shape: "hit" as const,
                  maxMs:
                    m.kind === "land" ? MOVEMENT_MS.lands : MOVEMENT_MS.enters,
                },
              },
            ]
          : [];
      });
      return from.length === 0
        ? []
        : [
            {
              id: `s${i + 1}`,
              by: "movement",
              atMs: m.atMs,
              hear: m.hear,
              why: "",
              gainDb: m.gainDb,
              from,
            },
          ];
    });
  }
}
