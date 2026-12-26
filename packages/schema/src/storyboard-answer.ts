import { z } from "zod";
import { Expression, PresenterPose } from "./avatar.js";
import { composeStoryboard, type Composition } from "./compose.js";
import { spokenWords, VISUAL_KEYS } from "./cues.js";
import { LookName, Side } from "./looks.js";
import {
  planIssues,
  sceneWordStarts,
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

const scene = z.strictObject({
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
const posed = scene.extend({
  presenter: z.strictObject({ pose: PresenterPose, expression: Expression }),
});

const answer = <S extends z.ZodType>(scenes: S) =>
  z.strictObject({
    rationale: z
      .string()
      .min(1)
      .describe("why these scenes tell this story well, for the owner"),
    look: LookName,
    sober: z.boolean().describe("true for a death or a disaster"),
    scenes: z.array(scenes).min(1).max(40),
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

type Answer = z.infer<ReturnType<typeof answer<typeof scene>>>;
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
export type StoryboardAnswer = Omit<Answer, "scenes"> & {
  scenes: (z.infer<typeof scene> &
    Partial<Pick<z.infer<typeof posed>, "presenter">> & {
      redraw?: boolean | null;
    })[];
};

/** Strict formats have no optional field: the presenter's and `redraw` are there or they are not. */
export const storyboardAnswerFor = ({
  presenter,
  drawn,
}: Pick<
  StoryboardInput,
  "presenter" | "drawn"
>): z.ZodType<StoryboardAnswer> => {
  if (!drawn) return presenter ? answer(posed) : answer(scene);
  return presenter
    ? answer(posed.extend(redraw))
    : answer(scene.extend(redraw));
};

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
}

/** The plan an answer means, and everything wrong with it (FR-SB-1, FR-SB-7). */
export function readStoryboard(
  answer: StoryboardAnswer,
  input: StoryboardInput,
  { resolve, complete }: AnswerLibrary,
): ReadStoryboard {
  const names = visualNames(input.visuals);
  const unread: PlanIssue[] = [];
  const scenes = answer.scenes.map((s, i): PlannedScene => {
    const id = `s${i + 1}`;
    let props: unknown;
    try {
      props = complete(s.scene, withVisuals(JSON.parse(s.props), names));
    } catch (error) {
      unread.push({
        path: ["plan", "scenes", i, "props"],
        message: `scene ${id}: its props are not JSON (${(error as Error).message})`,
      });
    }
    return {
      id,
      scene: s.scene,
      section: s.section,
      durationMs: 1,
      props,
      // The first one opens the video, whatever word it names.
      ...(i > 0 && { from: s.from }),
      side: s.side,
      ...(s.presenter && { presenter: s.presenter }),
    };
  });
  fromSentence(scenes, input.script).forEach((from, i) => {
    if (from) scenes[i]!.from = from;
  });
  const plan: StoryboardOutput["plan"] = {
    schemaVersion: STORYBOARD_SCHEMA_VERSION,
    channelId: input.channelId,
    language: input.language,
    captions: { style: input.captionStyle },
    look: answer.look,
    ...(answer.sober && { sober: true }),
    scenes,
  };
  const composed = composeStoryboard(
    plan,
    input.script,
    guessedTake(input.script),
    resolve,
  );
  const noTime: PlanIssue[] = [];
  scenes.forEach((s, i) => {
    const shown = composed.storyboard.scenes.find((c) => c.id === s.id);
    const { minMs } = resolve(s.scene) ?? { minMs: 1 };
    s.durationMs = shown ? Math.max(1, shown.endMs - shown.startMs) : minMs;
    if (!shown)
      noTime.push({
        path: ["plan", "scenes", i, "from"],
        message: `there is no time for scene ${s.id} (${s.scene}) before the next one: it needs at least ${(minMs / 1000).toFixed(1)} s`,
      });
  });
  const output: StoryboardOutput = {
    rationale: answer.rationale,
    plan,
    sceneRequests: answer.missing.map((m) => ({
      section: m.section,
      description: m.description,
      closestScene: m.closestScene,
    })),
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
  const broken = [
    ...unread,
    ...noTime,
    ...(StoryboardOutput.safeParse(output).error?.issues ?? []).map(
      ({ path, message }): PlanIssue => ({
        path: path.map((p) => (typeof p === "symbol" ? String(p) : p)),
        message: `${path.join(".")}: ${message}`,
      }),
    ),
    ...planIssues(output, input, resolve),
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
    .filter((_, i) => answer.scenes[i]!.redraw === false)
    .map((s) => s.id);
  return {
    output,
    composed,
    broken: [...broken, ...variety],
    weak,
    remarks,
    untouched,
  };
}
