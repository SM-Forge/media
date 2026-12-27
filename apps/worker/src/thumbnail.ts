import { mkdtemp, readFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { Exec } from "@media/agents";
import {
  drawingOf,
  drawnThumbnail,
  GLYPH_NAMES,
  THUMBNAIL_LAYOUTS,
  thumbnailCredit,
  thumbnailIssues,
  thumbnailsAlike,
  type SceneVisual,
  type ThumbnailImageProps,
  type ThumbnailLayoutName,
} from "@media/scenes";
import {
  PictureBox,
  Side,
  THUMBNAIL_OPTIONS,
  THUMBNAIL_SIZE,
  ThumbnailInput,
  ThumbnailOutput,
  type ClaimedJob,
  type CompleteRequest,
  type ThumbnailDesign,
  type ThumbnailIdea,
  type ThumbnailPicture,
} from "@media/schema";
import { z } from "zod";
import { runAgent, withLastFailure, type Runners } from "./agent.js";
import { runTool } from "./audio/tools.js";
import { unreadableOn } from "./checks/thumbnail.js";
import {
  inPhase,
  JobFailure,
  validInput,
  type JobContext,
} from "./handlers.js";
import {
  scriptLines,
  thumbnailCorrection,
  thumbnailPrompt,
  viewFiles,
  type ThumbnailView,
} from "./prompts/thumbnail.js";
import { pngSize, upload } from "./publish.js";
import type { ThumbnailRequest, Thumbnails } from "./render.js";
import { RULER, visualPictures } from "./storyboard-pictures.js";

/** Per run. */
export const THUMBNAIL_TIMEOUT_MS = 10 * 60 * 1000;
/** Three ideas, a look at them drawn, and one more only for a rule still broken. */
export const THUMBNAIL_RUNS = 3;
const NORMAL_RUNS = 2;
/** Instagram's limit for an image. */
const MAX_BYTES = 8_000_000;
/** The longest side of a picture the agent looks at. */
const VIEW_SIDE = 800;
const TOOL_TIMEOUT_MS = 60_000;

const text = (max: number) => z.string().trim().min(1).max(max);
const part = z.number().min(0).max(1);

/** What the agent writes: every field there, and names instead of ids. */
export const ThumbnailAnswer = z.strictObject({
  options: z
    .array(
      z.strictObject({
        idea: text(60),
        why: text(300),
        layout: z.enum(
          THUMBNAIL_LAYOUTS.map((l) => l.name) as [
            ThumbnailLayoutName,
            ...ThumbnailLayoutName[],
          ],
        ),
        words: z.array(text(60)).min(1).max(3),
        pictures: z
          .array(
            z.strictObject({
              name: z.string(),
              at: part.nullable(),
              crop: PictureBox,
            }),
          )
          .max(2),
        settings: z.strictObject({
          side: Side.nullable(),
          paint: z.enum(["ground", "accent", "alert"]).nullable(),
          place: z.enum(["top", "bottom"]).nullable(),
          font: z.enum(["sans", "serif"]).nullable(),
          shade: z.boolean().nullable(),
          grey: z.boolean().nullable(),
          tight: z.boolean().nullable(),
          glyph: z.enum(GLYPH_NAMES).nullable(),
          signs: z.string().max(24).nullable(),
          keys: z.string().max(24).nullable(),
          note: z.string().max(40).nullable(),
          moment: part.nullable(),
        }),
        facts: z.array(z.number().int()),
        lines: z.array(z.number().int()),
        scenes: z.array(z.string()),
      }),
    )
    .length(THUMBNAIL_OPTIONS),
  choice: z.number().int().min(1).max(THUMBNAIL_OPTIONS),
  reason: text(500),
});
export type ThumbnailAnswer = z.infer<typeof ThumbnailAnswer>;

/** How the thumbnails of a video went, for the worker's log. */
export interface ThumbnailReport {
  task: ThumbnailInput["task"]["type"];
  runs: number;
  seconds: number;
  /** Of these, without the agent: pictures prepared, options drawn, files made. */
  drawingSeconds: number;
  /** The rules its first answer broke. */
  corrected?: string[];
  layouts: string[];
}

export interface ThumbnailTools {
  exec: Exec;
  thumbnails: Thumbnails;
  say?: (report: ThumbnailReport) => void;
}

interface Read {
  answer: ThumbnailAnswer;
  ideas: ThumbnailIdea[];
  problems: string[];
}

/** The pictures a thumbnail may take from the research: no page, no logo. */
const usable = (input: ThumbnailInput) =>
  input.visuals.filter((v) => v.kind === "image" || v.kind === "video");

const WHOLE = { x: 0, y: 0, width: 1, height: 1 };

/** Props for the renderer, whose pictures load from short-lived addresses. */
async function propsFor(input: ThumbnailInput, ctx: JobContext) {
  const visuals: SceneVisual[] = await Promise.all(
    input.visuals.map(async (v) => ({
      ...v,
      url: await ctx.studio.assetUrl(v.assetId),
    })),
  );
  return (
    design: ThumbnailIdea,
    only?: ThumbnailImageProps["only"],
  ): ThumbnailImageProps => ({
    design,
    plan: input.plan,
    script: input.script,
    visuals,
    brandKit: input.brandKit,
    avatar: input.avatar,
    ...(only && { only }),
  });
}

/** One picture alone, for the agent to look at. */
const alone = (from: ThumbnailPicture["from"]): ThumbnailIdea => ({
  idea: "a picture",
  why: "a picture",
  layout: "full-picture",
  settings: {},
  pictures: [{ from, crop: WHOLE }],
  words: ["-"],
  credit: null,
  uses: { facts: [], lines: [], scenes: [] },
});

/** What the agent looks at: the pictures with lines to measure on, and the film's scenes. */
async function viewOf(
  input: ThumbnailInput,
  { exec, thumbnails }: ThumbnailTools,
  ctx: JobContext,
): Promise<ThumbnailView> {
  const visuals = usable(input);
  const { plan } = input;
  const dir = await mkdtemp(join(ctx.workdir, "view-"));
  const drawn = plan.scenes.filter((s) => drawingOf(plan, s.id));
  const ffmpeg = (args: string[]) =>
    runTool(
      exec,
      "ffmpeg",
      ["-hide_banner", "-loglevel", "error", "-y", ...args],
      { cwd: dir, timeoutMs: TOOL_TIMEOUT_MS },
    );
  const scenes = async () => {
    const props = await propsFor(input, ctx);
    await thumbnails(
      [
        ...drawn.map((s): ThumbnailRequest => ({
          props: props(alone({ type: "drawing", scene: s.id }), "picture"),
          output: join(dir, `drawing-${s.id}.jpg`),
          scale: 0.4,
        })),
        ...plan.scenes.map((s, i): ThumbnailRequest => ({
          props: props(
            alone({ type: "frame", scene: s.id, at: 0.85 }),
            "picture",
          ),
          output: join(dir, `${String(i).padStart(2, "0")}.jpg`),
          scale: 0.2,
        })),
      ],
      ctx.signal,
    );
    await ffmpeg([
      ...["-i", "%02d.jpg", "-frames:v", "1", "-q:v", "4"],
      ...["-vf", `tile=6x${Math.ceil(plan.scenes.length / 6)}`, "scenes.jpg"],
    ]);
    await Promise.all(
      drawn.map((s) =>
        ffmpeg([
          ...["-i", `drawing-${s.id}.jpg`, "-vf", RULER, "-q:v", "4"],
          `ruled-${s.id}.jpg`,
        ]),
      ),
    );
    return {
      scenes: join(dir, "scenes.jpg"),
      drawings: drawn.map((s) => ({
        scene: s.id,
        file: join(dir, `ruled-${s.id}.jpg`),
      })),
    };
  };
  const [pictures, film] = await Promise.all([
    visualPictures({ visuals }, { exec }, ctx, VIEW_SIDE),
    // Without the film's own pictures there are still those of the research.
    scenes().catch(() => {
      ctx.signal.throwIfAborted();
      return { scenes: undefined, drawings: [] };
    }),
  ]);
  return {
    ...film,
    visuals: visuals.map((visual, i) => {
      const name = `v${i + 1}`;
      const seen = pictures.find((p) => p.name === name);
      return { name, visual, file: seen?.file, frames: seen?.frames };
    }),
  };
}

/** The picture an answer names; undefined when there is none of that name. */
function pictureOf(
  { name, at, crop }: ThumbnailAnswer["options"][number]["pictures"][number],
  input: ThumbnailInput,
  view: ThumbnailView,
): ThumbnailPicture | undefined {
  const bare = name.replaceAll("`", "").trim();
  const box = {
    ...crop,
    width: Math.max(0.02, crop.width),
    height: Math.max(0.02, crop.height),
  };
  const visual = view.visuals.find((v) => v.name === bare);
  if (visual)
    return {
      from: { type: "visual", visual: visual.visual.assetId },
      crop: box,
    };
  const [, type, scene] = /^(drawing|frame) (\S+)$/.exec(bare) ?? [];
  if (!scene || !input.plan.scenes.some((s) => s.id === scene))
    return undefined;
  return {
    from:
      type === "drawing"
        ? { type, scene }
        : { type: "frame", scene, at: at ?? 0.85 },
    crop: box,
  };
}

const pick = (from: readonly string[], numbers: readonly number[]) => [
  ...new Set(numbers.flatMap((n) => from[n - 1] ?? [])),
];

/** The answer as ideas, with every rule that code can check (ADR-M19). */
function readAnswer(
  answer: ThumbnailAnswer,
  input: ThumbnailInput,
  view: ThumbnailView,
): Read {
  const problems: string[] = [];
  const said = scriptLines(input);
  const ideas = answer.options.map((o, i): ThumbnailIdea => {
    const pictures = o.pictures.flatMap((p) => {
      const found = pictureOf(p, input, view);
      if (!found)
        problems.push(`option ${i + 1}: there is no picture "${p.name}"`);
      return found ?? [];
    });
    const idea: ThumbnailIdea = {
      idea: o.idea,
      why: o.why,
      layout: o.layout,
      settings: Object.fromEntries(
        Object.entries(o.settings).filter(
          (s): s is [string, string | number | boolean] =>
            s[1] !== null && s[1] !== "",
        ),
      ),
      pictures,
      words: o.words,
      credit: thumbnailCredit(pictures, input.plan, input.visuals),
      uses: {
        facts: pick(input.facts, o.facts),
        lines: pick(said, o.lines),
        scenes: o.scenes.filter((id) =>
          input.plan.scenes.some((s) => s.id === id),
        ),
      },
    };
    problems.push(
      ...thumbnailIssues(idea, input).map(
        (x) => `option ${i + 1}: ${x.message}`,
      ),
    );
    return idea;
  });
  if (input.task.type === "ideas") {
    problems.push(...thumbnailsAlike(ideas, input));
    const { layout } = ideas[answer.choice - 1]!;
    if (input.recent.slice(0, 2).some((r) => r.layout === layout))
      problems.push(
        `the choice has the layout ${layout}, as one of the channel's last two videos: choose another option`,
      );
  } else if (
    ideas.some((a, i) =>
      ideas
        .slice(i + 1)
        .some((b) =>
          isDeepStrictEqual(
            [a.layout, a.words, a.pictures, a.settings],
            [b.layout, b.words, b.pictures, b.settings],
          ),
        ),
    )
  )
    problems.push("two variants are the same");
  return { answer, ideas, problems };
}

/** The options drawn for the agent, large and at the size of a grid; and what cannot be read on them. */
async function lookAt(
  ideas: readonly ThumbnailIdea[],
  input: ThumbnailInput,
  { exec, thumbnails }: ThumbnailTools,
  ctx: JobContext,
): Promise<{ sheets: string[]; problems: string[] }> {
  const dir = await mkdtemp(join(ctx.workdir, "options-"));
  const props = await propsFor(input, ctx);
  await thumbnails(
    ideas.flatMap((idea, i): ThumbnailRequest[] => [
      { props: props(idea), output: join(dir, `${i}.jpg`), scale: 0.5 },
      {
        props: props(idea, "ground"),
        output: join(dir, `ground-${i}.png`),
        scale: 0.2,
      },
    ]),
    ctx.signal,
  );
  const sheet = async (width: number, name: string) => {
    await runTool(
      exec,
      "ffmpeg",
      [
        ...["-hide_banner", "-loglevel", "error", "-y"],
        ...["-start_number", "0", "-i", "%d.jpg", "-frames:v", "1"],
        ...["-vf", `scale=${width}:-2,tile=${ideas.length}x1:padding=16`],
        ...["-q:v", "2", name],
      ],
      { cwd: dir, timeoutMs: TOOL_TIMEOUT_MS },
    );
    return join(dir, name);
  };
  const problems: string[] = [];
  for (const [i, idea] of ideas.entries()) {
    const drawn = drawnThumbnail(idea, input.plan, input.brandKit);
    const lost = await unreadableOn(join(dir, `ground-${i}.png`), drawn, {
      exec,
      dir,
    });
    problems.push(
      ...lost.map(
        (b) =>
          `option ${i + 1}: “${b.lines.join(" ")}” does not stand out from the picture behind it: another \`place\`, \`side\` or crop, or keep the shade`,
      ),
    );
  }
  return {
    sheets: [await sheet(500, "large.jpg"), await sheet(120, "grid.jpg")],
    problems,
  };
}

/** Three ideas or variants from the agent, looked at and corrected. */
async function ideasFrom(
  runners: Runners,
  input: ThumbnailInput,
  job: ClaimedJob,
  tools: ThumbnailTools,
  ctx: JobContext,
  clock: Clock,
): Promise<Read & { runs: number; corrected: string[] }> {
  if (usable(input).length > 0) ctx.report({ phase: "collecting" });
  const view = await clock.drawing(viewOf(input, tools, ctx));
  const prompt = withLastFailure(thumbnailPrompt(input, view), job);
  const seen = viewFiles(view);
  const ask = async (
    text: string,
    images: readonly string[],
    stage: JobContext,
  ) => {
    const { output } = await runAgent(runners, input.agentOrder, stage, {
      kind: "thumbnail",
      prompt: text,
      cwd: ctx.workdir,
      images: [...seen, ...images],
      outputSchema: ThumbnailAnswer,
      timeoutMs: THUMBNAIL_TIMEOUT_MS,
    });
    return readAnswer(output, input, view);
  };

  let read = await ask(prompt, [], ctx);
  let corrected: string[] | undefined;
  let good: Read | undefined;
  for (let runs = 1; ; runs += 1) {
    ctx.report({ phase: "reviewing" });
    const look = await clock.drawing(lookAt(read.ideas, input, tools, ctx));
    const problems = [...read.problems, ...look.problems];
    corrected ??= problems;
    if (problems.length === 0) good = read;
    if (runs >= NORMAL_RUNS && good) return { ...good, runs, corrected };
    if (runs === THUMBNAIL_RUNS)
      throw new JobFailure("invalid_output", problems.join("; "));
    try {
      read = await ask(
        thumbnailCorrection(prompt, {
          previous: read.answer,
          problems,
          images: seen.length,
          seen: true,
        }),
        look.sheets,
        inPhase(ctx, "reviewing"),
      );
    } catch (error) {
      ctx.signal.throwIfAborted();
      // Three good options are not paid for twice because a limit or an
      // error came during the second look.
      if (good) return { ...good, runs, corrected };
      throw error;
    }
  }
}

interface Clock {
  drawing: <T>(work: Promise<T>) => Promise<T>;
}

/** Every option as a PNG and a JPEG, uploaded. */
async function files(
  designs: readonly ThumbnailDesign[],
  input: ThumbnailInput,
  job: ClaimedJob,
  { thumbnails }: ThumbnailTools,
  ctx: JobContext,
) {
  ctx.report({ phase: "cover" });
  const dir = await mkdtemp(join(ctx.workdir, "thumbnails-"));
  const props = await propsFor(input, ctx);
  const file = (i: number, as: "png" | "jpg") => join(dir, `${i}.${as}`);
  await thumbnails(
    designs.flatMap((design, i) =>
      (["png", "jpg"] as const).map((as) => ({
        props: props(design),
        output: file(i, as),
      })),
    ),
    ctx.signal,
  );
  const images = await Promise.all(
    designs.map(async (_, i) => {
      const [png, jpeg] = await Promise.all(
        (["png", "jpg"] as const).map(
          async (as) => new Uint8Array(await readFile(file(i, as))),
        ),
      );
      const size = pngSize(png!);
      if (
        size?.width !== THUMBNAIL_SIZE.width ||
        size.height !== THUMBNAIL_SIZE.height
      )
        throw new JobFailure(
          "invalid_output",
          `thumbnail ${i + 1} is not a ${THUMBNAIL_SIZE.width}×${THUMBNAIL_SIZE.height} PNG`,
        );
      if (jpeg![0] !== 0xff || jpeg![1] !== 0xd8)
        throw new JobFailure(
          "invalid_output",
          `thumbnail ${i + 1} has no JPEG`,
        );
      if (Math.max(png!.byteLength, jpeg!.byteLength) > MAX_BYTES)
        throw new JobFailure(
          "invalid_output",
          `thumbnail ${i + 1} is larger than 8 MB`,
        );
      return { png: png!, jpeg: jpeg! };
    }),
  );
  ctx.report({ phase: "uploading" });
  return Promise.all(
    images.map(async ({ png, jpeg }) => {
      const [pngAssetId, jpegAssetId] = await Promise.all([
        upload(ctx, job, "thumbnail", png, "image/png"),
        upload(ctx, job, "thumbnail_jpeg", jpeg, "image/jpeg"),
      ]);
      return { pngAssetId, jpegAssetId };
    }),
  );
}

/**
 * The `thumbnail` job (V12-100, FR-PL-1, FR-PL-8, ADR-M19). The agent writes
 * three options, sees them drawn, large and in a phone's grid, corrects them
 * and chooses one. Changed words (`redraw`) are drawn without it. An answer
 * that still breaks a rule fails the attempt, as in every other step.
 */
export function thumbnailHandler(runners: Runners, tools: ThumbnailTools) {
  return async (job: ClaimedJob, ctx: JobContext): Promise<CompleteRequest> => {
    const input = validInput(ThumbnailInput.safeParse(job.input), "thumbnail");
    const started = Date.now();
    let drawingMs = 0;
    const clock: Clock = {
      drawing: async (work) => {
        const from = Date.now();
        try {
          return await work;
        } finally {
          drawingMs += Date.now() - from;
        }
      },
    };
    const { task } = input;
    const made =
      task.type === "redraw"
        ? undefined
        : await ideasFrom(runners, input, job, tools, ctx, clock);
    const { designs, tip, choice } =
      task.type === "redraw"
        ? { designs: task.options, tip: task.tip, choice: task.choice }
        : {
            designs: made!.ideas.map((idea) => ({ ...idea, firstWords: null })),
            tip: {
              option: made!.answer.choice - 1,
              reason: made!.answer.reason,
            },
            choice: {
              option: made!.answer.choice - 1,
              by: "agent" as const,
            },
          };
    const assets = await clock.drawing(files(designs, input, job, tools, ctx));
    const output = ThumbnailOutput.parse({
      type: "options",
      options: designs.map((design, i) => ({ ...design, ...assets[i]! })),
      tip,
      choice,
    });
    tools.say?.({
      task: task.type,
      runs: made?.runs ?? 0,
      seconds: Math.round((Date.now() - started) / 1000),
      drawingSeconds: Math.round(drawingMs / 1000),
      ...(made && made.corrected.length > 0 && { corrected: made.corrected }),
      layouts: designs.map((d) => d.layout),
    });
    return {
      output,
      assetIds: assets.flatMap((a) => [a.pngAssetId, a.jpegAssetId]),
    };
  };
}
