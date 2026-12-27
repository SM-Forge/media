import { z } from "zod";
import { Expression, PresenterPose } from "./avatar.js";
import { composeStoryboard, type Composition } from "./compose.js";
import { spokenWords, VISUAL_KEYS } from "./cues.js";
import { LookName, Side } from "./looks.js";
import {
  planIssues,
  sceneWordStarts,
  wordsDuring,
  StoryboardOutput,
  type PlanIssue,
  type PlannedScene,
  type StoryboardInput,
} from "./plan.js";
import {
  paceIssues,
  pictureIssues,
  sharpIssues,
  sourceIssues,
  truthIssues,
  varietyIssues,
} from "./pace.js";
import {
  STORYBOARD_SCHEMA_VERSION,
  type SceneBounds,
  type SceneResolver,
} from "./storyboard.js";
import { guessedTake } from "./take.js";

// V12-28: what the storyboard agent writes. Only what it decides: the channel,
// the language, the ids and the lengths are the Studio's. `props` is a JSON
// text, since each scene has its own: a format with the props of every scene
// goes over the limits of Codex, and would be sent with every run.

export const scene = z.strictObject({
  section: z
    .number()
    .int()
    .min(0)
    .describe("the index of the script section it is shown during"),
  from: z
    .string()
    .describe("the spoken word it starts on, exactly as the script writes it"),
  scene: z.string().describe("key@version, from the catalogue"),
  side: Side,
  props: z.string().describe("the scene's props: one JSON object, as text"),
});
export const posed = scene.extend({
  presenter: z.strictObject({ pose: PresenterPose, expression: Expression }),
});

export const answerDetails = z.strictObject({
  rationale: z
    .string()
    .min(1)
    .describe("why these scenes tell this story well, for the owner"),
  look: LookName,
  sober: z.boolean().describe("true for a death or a disaster"),
  missing: z
    .array(
      z.strictObject({
        section: z.number().int().min(0),
        description: z.string(),
        closestScene: z.string(),
      }),
    )
    .describe("the scenes that would have been needed; usually empty"),
});

const sceneList = <S extends z.ZodType>(schema: S) =>
  z.array(schema).min(1).max(40);

/** V12-52: whether an earlier drawing must be made anew, for the worker only. */
const redraw = {
  redraw: z
    .boolean()
    .nullable()
    .describe(
      "for a drawing: false only when nothing the owner says concerns it; null for any other scene",
    ),
};
/** A scene has its presenter only when one is on screen for the whole video, and `redraw` only when there are earlier drawings. */
export type StoryboardAnswer = z.infer<typeof answerDetails> & {
  scenes: (z.infer<typeof scene> &
    Partial<Pick<z.infer<typeof posed>, "presenter">> & {
      id?: string;
      redraw?: boolean | null;
    })[];
};

/** Each branch is closed and required throughout, for both CLIs. */
export function storyboardAnswerFor(
  { presenter, drawn }: Pick<StoryboardInput, "presenter" | "drawn">,
  revision = false,
): z.ZodType<StoryboardAnswer> {
  const poses = presenter ? posed : scene;
  const fields = drawn ? poses.extend(redraw) : poses;
  const whole = sceneList(fields);
  return answerDetails.extend({
    scenes: revision
      ? z.union([sceneList(fields.extend({ id: z.string().min(1) })), whole])
      : whole,
  });
}

/** A partial answer that cannot be applied as a unit. */
export class UnusableStoryboardRevision extends Error {}

export interface StoryboardRevision {
  previous: StoryboardOutput;
  /** Earlier drawings approved for reuse, or untouched by changes to this draft. */
  untouched: readonly string[];
  /** A drawing Studio did not send back must be addressed by the agent. */
  required: readonly string[];
}

/** What the library knows that an answer may leave out. */
export interface AnswerLibrary {
  resolve: SceneResolver;
  /** The props with `null` for everything left out. */
  complete: (scene: string, props: unknown) => unknown;
}

/** The short names the agent uses for the research's visuals: `v1`, `v2`… */
export const visualNames = (
  visuals: StoryboardInput["visuals"],
): Map<string, string> =>
  new Map(visuals.map((v, i) => [`v${i + 1}`, v.assetId]));

function withVisuals(
  props: unknown,
  names: ReadonlyMap<string, string>,
): unknown {
  if (Array.isArray(props)) return props.map((p) => withVisuals(p, names));
  if (typeof props !== "object" || props === null) return props;
  return Object.fromEntries(
    Object.entries(props).map(([key, value]) => [
      key,
      (VISUAL_KEYS as readonly string[]).includes(key) &&
      typeof value === "string"
        ? (names.get(value) ?? value)
        : withVisuals(value, names),
    ]),
  );
}

/** A cut this few words into a sentence comes at its start instead: the eye changes with the thought. */
const LATE_WORDS = 2;

/** The words a scene starts on, moved back to the start of its sentence when it is that close. */
function fromSentence(
  scenes: readonly PlannedScene[],
  script: StoryboardInput["script"],
): (string | undefined)[] {
  const starts = sceneWordStarts(scenes, script);
  return scenes.map((s, i) => {
    const at = starts[i];
    if (at === null || at === undefined || at < 0) return s.from;
    const words = spokenWords(script.sections[s.section]!.text);
    let first = at;
    while (first > 0 && !/[.?!…]["»”’)]*$/.test(words[first - 1]!)) first -= 1;
    const before = scenes[i - 1];
    const taken = before?.section === s.section ? (starts[i - 1] ?? 0) : -1;
    if (at === first || at - first > LATE_WORDS || taken >= first)
      return s.from;
    return words
      .slice(first, first + 4)
      .join(" ")
      .slice(0, 60)
      .trim();
  });
}

export interface ReadStoryboard {
  output: StoryboardOutput;
  /** On a guess of the take: when the scenes start and end, about. */
  composed: Composition;
  /** What makes the plan unusable. */
  broken: PlanIssue[];
  /** What a better plan would not do: worth another try, never a failure. */
  weak: PlanIssue[];
  /** The ids of the scenes whose earlier drawing the owner's words leave alone (V12-52); not a part of the plan. */
  untouched: string[];
  /** What may be better: told with a correction that runs anyway, never a reason for one (V12-44). */
  remarks: PlanIssue[];
  /** A cut moved outside the returned scenes. Retry against the same base. */
  affected: PlanIssue[];
}

/** The plan an answer means, and everything wrong with it (FR-SB-1, FR-SB-7). */
export function readStoryboard(
  answer: StoryboardAnswer,
  input: StoryboardInput,
  { resolve, complete }: AnswerLibrary,
  revision?: StoryboardRevision,
): ReadStoryboard {
  const names = visualNames(input.visuals);
  const unread: PlanIssue[] = [];
  const base = answer.scenes[0]?.id === undefined ? undefined : revision;
  const previous = base?.previous.plan;
  const replacements = new Map(answer.scenes.map((s) => [s.id, s]));
  if (previous) {
    const ids = new Set(previous.scenes.map((s) => s.id));
    if (
      replacements.size !== answer.scenes.length ||
      [...replacements.keys()].some((id) => !id || !ids.has(id))
    )
      throw new UnusableStoryboardRevision(
        "return each changed scene once, using an id from the previous plan",
      );
    if (
      answer.look !== previous.look ||
      answer.sober !== (previous.sober ?? false)
    )
      throw new UnusableStoryboardRevision(
        "a new look or sober setting requires a whole storyboard",
      );
    if (base.required.some((id) => !replacements.has(id)))
      throw new UnusableStoryboardRevision(
        "include each drawing that needs to be made again",
      );
  }

  const entries = previous
    ? previous.scenes.map((s) => replacements.get(s.id))
    : answer.scenes;
  const scenes = entries.map((s, i): PlannedScene => {
    const id = previous?.scenes[i]?.id ?? `s${i + 1}`;
    if (!s) return previous!.scenes[i]!;
    let props: unknown;
    try {
      props = complete(s.scene, withVisuals(JSON.parse(s.props), names));
    } catch (error) {
      if (previous)
        throw new UnusableStoryboardRevision(
          `scene ${id}: its props are not JSON`,
        );
      unread.push({
        path: ["plan", "scenes", i, "props"],
        message: `scene ${id}: its props are not JSON (${(error as Error).message})`,
      });
    }
    return {
      id,
      scene: s.scene,
      section: s.section,
      durationMs: previous?.scenes[i]?.durationMs ?? 1,
      props,
      // The first one opens the video, whatever word it names.
      ...(i > 0 && { from: s.from }),
      side: s.side,
      ...(s.presenter && { presenter: s.presenter }),
    };
  });
  fromSentence(scenes, input.script).forEach((from, i) => {
    if (from && entries[i]) scenes[i]!.from = from;
  });
  const plan: StoryboardOutput["plan"] = {
    ...previous,
    schemaVersion: STORYBOARD_SCHEMA_VERSION,
    channelId: input.channelId,
    language: input.language,
    captions: { style: input.captionStyle },
    look: answer.look,
    ...(!previous && answer.sober && { sober: true }),
    scenes,
  };
  const take = guessedTake(input.script);
  const composed = composeStoryboard(plan, input.script, take, resolve);
  const before =
    previous && composeStoryboard(previous, input.script, take, resolve);
  const noTime: PlanIssue[] = [];
  const affected: PlanIssue[] = [];
  scenes.forEach((s, i) => {
    const shown = composed.storyboard.scenes.find((c) => c.id === s.id);
    const { minMs } = resolve(s.scene) ?? { minMs: 1 };
    if (entries[i]) {
      s.durationMs = shown ? Math.max(1, shown.endMs - shown.startMs) : minMs;
    } else if (previous) {
      const was = before?.storyboard.scenes.find((c) => c.id === s.id);
      if (
        was?.startMs !== shown?.startMs ||
        was?.endMs !== shown?.endMs ||
        JSON.stringify(wordsDuring(previous, input.script, i)) !==
          JSON.stringify(wordsDuring(plan, input.script, i))
      )
        affected.push({
          path: ["plan", "scenes", i, "from"],
          message: `the edit moves a cut or changes the words in scene ${s.id}: include that neighbour in the changes, or keep its timing and words`,
        });
    }
    if (!shown)
      noTime.push({
        path: ["plan", "scenes", i, "from"],
        message: `there is no time for scene ${s.id} (${s.scene}) before the next one: it needs at least ${(minMs / 1000).toFixed(1)} s`,
      });
  });
  const output: StoryboardOutput = {
    rationale: answer.rationale,
    plan,
    sceneRequests: answer.missing,
  };
  /** What a scene says of its own props, once they are valid. */
  const ownIssues = (
    ask: (scene: SceneBounds, props: unknown) => string | undefined,
  ): PlanIssue[] =>
    scenes.flatMap((s, i) => {
      const scene = resolve(s.scene);
      const read = scene?.propsSchema.safeParse(s.props);
      const why = scene && read?.success ? ask(scene, read.data) : undefined;
      return why
        ? [
            {
              path: ["plan", "scenes", i, "props"],
              message: `scene ${s.id} (${s.scene}): ${why}`,
            },
          ]
        : [];
    });
  // V12-57: a drawing left out and kept needs no other `instead`: the earlier
  // plan carries none once it was drawn.
  const isKept = ({ path }: PlanIssue): boolean => {
    const i = path[2] as number;
    return (
      path[4] === "instead" &&
      !entries[i] &&
      !!base?.untouched.includes(scenes[i]!.id)
    );
  };
  const broken = [
    ...unread,
    ...noTime,
    ...(StoryboardOutput.safeParse(output).error?.issues ?? []).map(
      ({ path, message }): PlanIssue => ({
        path: path.map((p) => (typeof p === "symbol" ? String(p) : p)),
        message: `${path.join(".")}: ${message}`,
      }),
    ),
    ...planIssues(output, input, resolve).filter((issue) => !isKept(issue)),
    ...ownIssues((scene, props) => scene.untrue?.(props)),
    ...truthIssues(output, input),
    ...sharpIssues(output, input.visuals, resolve),
  ];
  const weak = [
    ...pictureIssues(output, input.visuals, resolve),
    ...paceIssues(composed.storyboard, resolve),
  ];
  const remarks = [
    ...ownIssues((scene, props) => scene.unclear?.(props, input.visuals)),
    ...sourceIssues(output, input),
  ];
  // What the owner asks for wins over what the last videos looked like.
  const recent = input.comment === null ? (input.recent ?? []) : [];
  const variety = varietyIssues(output, recent, resolve);
  // Anything but a clear no: it is drawn again.
  const untouched = scenes
    .filter((s, i) =>
      entries[i] ? entries[i].redraw === false : base?.untouched.includes(s.id),
    )
    .map((s) => s.id);
  return {
    output,
    composed,
    broken: [...broken, ...variety, ...affected],
    affected,
    weak,
    remarks,
    untouched,
  };
}
