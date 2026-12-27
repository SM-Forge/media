import { z } from "zod";
import { BrandKit } from "./channel.js";
import { AgentId, Id, Language } from "./common.js";
import { FinalInput } from "./final.js";
import { StoryboardPlan } from "./plan.js";
import { ScriptOutput } from "./steps.js";
import { narration } from "./voice.js";
import { PictureBox, Visual } from "./visuals.js";

// The thumbnail step (V12-99, ADR-M19): three options as data, their images,
// and the one that is chosen. The worker draws them; the Studio stores them.

export const THUMBNAIL_OPTIONS = 3;
/** Drawn upright; the words stay inside the middle square, which every cut keeps. */
export const THUMBNAIL_SIZE = { width: 1080, height: 1920 } as const;

const Line = z.string().trim().min(1);

/**
 * The name of a layout. Any name is valid in what is stored, so that a layout
 * added or dropped later breaks no page: only the worker, which draws them,
 * holds the list.
 */
export const ThumbnailLayout = z
  .string()
  .regex(/^[a-z][a-z0-9-]{0,39}$/, "lowercase letters, digits and dashes");

/** One picture, and the part of it that is shown. */
export const ThumbnailPicture = z.strictObject({
  from: z.discriminatedUnion("type", [
    /** One of the input's `visuals`, by its file. */
    z.strictObject({ type: z.literal("visual"), visual: Id }),
    /** The drawing of a scene of the plan, as it is or closer. */
    z.strictObject({ type: z.literal("drawing"), scene: Line }),
    /** A frame of a scene of the plan, at this part of its length. */
    z.strictObject({
      type: z.literal("frame"),
      scene: Line,
      at: z.number().min(0).max(1),
    }),
  ]),
  crop: PictureBox.refine((c) => c.width > 0 && c.height > 0, {
    message: "a crop shows something",
  }),
});
export type ThumbnailPicture = z.infer<typeof ThumbnailPicture>;

/** The words on the image, in the order the layout places them. `\n` starts a new line. */
export const ThumbnailWords = z.array(Line.max(60)).min(1).max(3);
export type ThumbnailWords = z.infer<typeof ThumbnailWords>;

/** One option as the agent writes it. */
export const ThumbnailIdea = z.strictObject({
  /** What the owner calls it: "A wanted poster". */
  idea: Line.max(60),
  /** Why it works, in a line or two. */
  why: Line.max(300),
  layout: ThumbnailLayout,
  /** What only this layout reads, such as a colour or a shape. */
  settings: z
    .record(z.string(), z.union([z.string().max(200), z.number(), z.boolean()]))
    .default({}),
  pictures: z.array(ThumbnailPicture).max(4),
  words: ThumbnailWords,
  /** Who made the pictures, very small on the image; null when no licence asks for it. */
  credit: Line.max(200).nullable(),
  /**
   * What it says and shows, besides its `pictures`: only a change of these
   * makes it out of date (FR-PL-6).
   */
  uses: z.strictObject({
    /** Of the input's `facts`, word for word. */
    facts: z.array(Line),
    /** Passages of the script, word for word. */
    lines: z.array(Line),
    /** Ids of scenes of the plan. */
    scenes: z.array(Line),
  }),
});
export type ThumbnailIdea = z.infer<typeof ThumbnailIdea>;

/** An idea the owner may have put other words on. */
export const ThumbnailDesign = ThumbnailIdea.extend({
  /** The agent's words, when `words` are the owner's; else null. */
  firstWords: ThumbnailWords.nullable(),
});
export type ThumbnailDesign = z.infer<typeof ThumbnailDesign>;

/** An option with its images, all uploaded by the job that names them, as `thumbnail` and `thumbnail_jpeg`. */
export const ThumbnailOption = ThumbnailDesign.extend({
  pngAssetId: Id,
  /** Instagram takes JPEG only. Each option has one, so choosing needs no job. */
  jpegAssetId: Id,
});
export type ThumbnailOption = z.infer<typeof ThumbnailOption>;

const Place = z
  .number()
  .int()
  .min(0)
  .max(THUMBNAIL_OPTIONS - 1);
const three = <T extends z.ZodType>(of: T) =>
  z.array(of).length(THUMBNAIL_OPTIONS);

/** The option the agent would take, and why. It stays when the owner takes another. */
export const ThumbnailTip = z.strictObject({
  option: Place,
  reason: Line.max(500),
});
export type ThumbnailTip = z.infer<typeof ThumbnailTip>;

/** Who chose: the agent, until the owner does. */
export const ThumbnailChoice = z.strictObject({
  option: Place,
  by: z.enum(["agent", "owner"]),
});
export type ThumbnailChoice = z.infer<typeof ThumbnailChoice>;

/** What a job is to do. Only the first two ask the agent. */
export const ThumbnailTask = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("ideas") }),
  z.strictObject({ type: z.literal("variants"), of: ThumbnailIdea }),
  /** Changed words: all three are drawn, so that the version has its own files. */
  z.strictObject({
    type: z.literal("redraw"),
    options: three(ThumbnailDesign),
    tip: ThumbnailTip,
    choice: ThumbnailChoice,
    /** The owner approved it with these words: no gate when it is drawn. */
    approve: z.boolean(),
  }),
]);
export type ThumbnailTask = z.infer<typeof ThumbnailTask>;

/** What the last videos of the channel show, newest first, so that this one differs. */
export const RecentThumbnail = z.strictObject({
  title: z.string().min(1),
  layout: ThumbnailLayout,
  words: ThumbnailWords,
});
export type RecentThumbnail = z.infer<typeof RecentThumbnail>;

/** TRD §7 `thumbnail`: what the job gets. */
export const ThumbnailInput = z.strictObject({
  task: ThumbnailTask,
  language: Language,
  title: z.string().min(1),
  /** Also how it ends: an answer left to the comments is not given away. */
  script: ScriptOutput,
  /** With its drawings, its look, and whether it is sober. */
  plan: StoryboardPlan,
  /** The only pictures from outside, with their credits and licences. */
  visuals: z.array(Visual),
  facts: z.array(z.string()),
  brandKit: BrandKit,
  /** For a frame of a scene that shows the avatar. */
  avatar: FinalInput.shape.avatar,
  styleMd: z.string(),
  agentOrder: z.array(AgentId).min(1),
  /** The owner's words, with the ideas before (`revisionComment`). */
  comment: z.string().min(1).nullable(),
  /** Read when the job starts. */
  recent: z.array(RecentThumbnail).default([]),
});
export type ThumbnailInput = z.infer<typeof ThumbnailInput>;

/** The step's output: three options, or the plain title card the owner went on with. */
export const ThumbnailOutput = z.discriminatedUnion("type", [
  z
    .strictObject({
      type: z.literal("options"),
      options: three(ThumbnailOption),
      tip: ThumbnailTip,
      choice: ThumbnailChoice,
    })
    .refine(
      (o) => o.choice.by === "owner" || o.choice.option === o.tip.option,
      {
        message: "the agent chooses the option it names",
        path: ["choice"],
      },
    ),
  /** No image: the publish pack draws its cover, as before this step. */
  z.strictObject({ type: z.literal("title_card") }),
]);
export type ThumbnailOutput = z.infer<typeof ThumbnailOutput>;

/** The chosen option; undefined for a plain title card. */
export const chosenThumbnail = (
  output: ThumbnailOutput,
): ThumbnailOption | undefined =>
  output.type === "options" ? output.options[output.choice.option] : undefined;

const IdeaOnly = z.object(ThumbnailIdea.shape);
/** The options as the agent writes them, without what the worker and the owner added. */
export const agentIdeas = (
  output: ThumbnailOutput,
): ThumbnailIdea[] | undefined =>
  output.type === "options"
    ? output.options.map((option) => IdeaOnly.parse(option))
    : undefined;

const DesignOnly = z.object(ThumbnailDesign.shape);
/** The options without their images, to draw them again. */
export const thumbnailDesigns = (
  options: readonly ThumbnailOption[],
): ThumbnailDesign[] => options.map((option) => DesignOnly.parse(option));

/**
 * The output for this input. An option names only what the input holds, or
 * nothing could tell later whether it is out of date (FR-PL-6). That a redraw
 * changes only the images is checked where it is stored.
 */
export function thumbnailOutputFor({
  task,
  script,
  plan,
  visuals,
  facts,
}: ThumbnailInput) {
  const said = narration(script);
  const scenes = new Set(plan.scenes.map((s) => s.id));
  const files = new Set(visuals.map((v) => v.assetId));
  return ThumbnailOutput.superRefine((output, ctx) => {
    const wrong = (path: (string | number)[], message: string) =>
      ctx.addIssue({ code: "custom", path, message });
    if (output.type !== "options")
      return wrong(["type"], "only the owner goes on without a thumbnail");
    // It may be of an older plan's pictures, and the owner's choice.
    if (task.type === "redraw") return;
    if (output.choice.by !== "agent")
      wrong(["choice", "by"], "the agent chooses until the owner does");
    output.options.forEach(({ pictures, uses, firstWords }, i) => {
      const at = ["options", i];
      if (firstWords)
        wrong([...at, "firstWords"], "only the owner changes the words");
      for (const { from } of pictures)
        if (
          from.type === "visual"
            ? !files.has(from.visual)
            : !scenes.has(from.scene)
        )
          wrong(
            [...at, "pictures"],
            from.type === "visual"
              ? `there is no picture ${from.visual}`
              : `there is no scene ${from.scene}`,
          );
      for (const scene of uses.scenes)
        if (!scenes.has(scene))
          wrong([...at, "uses", "scenes"], `there is no scene ${scene}`);
      for (const fact of uses.facts)
        if (!facts.includes(fact))
          wrong([...at, "uses", "facts"], `not one of the facts: ${fact}`);
      for (const line of uses.lines)
        if (!said.includes(line))
          wrong([...at, "uses", "lines"], `the script does not say: ${line}`);
    });
  });
}

/**
 * `POST /api/steps/:id/thumbnail`, which answers with the video like the other
 * step actions: what the owner can ask of the step besides a plain approval, a retry and a
 * rejection. Each makes a new version.
 */
export const ThumbnailAction = z.discriminatedUnion("action", [
  /** Take an option and approve; of an older version, or one out of date, too. No job. */
  z.strictObject({ action: z.literal("choose"), option: Place }),
  /** Other words on an option, drawn again with no agent. */
  z.strictObject({
    action: z.literal("words"),
    option: Place,
    words: ThumbnailWords,
    approve: z.boolean(),
  }),
  /** Three others from the agent: new ideas, or variants of one option. */
  z.strictObject({
    action: z.literal("others"),
    comment: Line.max(2000),
    variantsOf: Place.nullable(),
  }),
  /** Go on without one, after a failure. No job. */
  z.strictObject({ action: z.literal("title_card") }),
]);
export type ThumbnailAction = z.infer<typeof ThumbnailAction>;
