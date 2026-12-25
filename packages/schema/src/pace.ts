import { CUE_KEYS, cuesOf, findCue, VISUAL_KEYS } from "./cues.js";
import { figuresIn } from "./figures.js";
import { numbersIn } from "./steps.js";
import type {
  PlanIssue,
  RecentStoryboard,
  StoryboardInput,
  StoryboardOutput,
} from "./plan.js";
import { VARIETY } from "./stories.js";
import type { SceneResolver, Storyboard } from "./storyboard.js";
import { LANDED_MS } from "./compose.js";

// V12-28 (FR-SB-7): the rules a new storyboard keeps so that a video holds
// the eye and looks like no other. They are for what an agent plans now, never
// for a storyboard that exists.

/** Something changes at least this often. A change itself takes about half a second. */
export const MAX_STILL_MS = 1500;
const CHANGE_MS = 500;
/** A scene that opens empty waits no longer than this for its first word. */
const MAX_BARE_MS = 600;
/** How often one scene may come in a video. */
export const MAX_SAME_SCENE = 2;

export const sceneKey = (ref: string): string => ref.split("@")[0]!;

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

/**
 * Where a storyboard stands still, opens empty, or cuts before what just
 * landed was seen. On a guessed take, about right (see `guessedTake`).
 */
export function paceIssues(
  { scenes, captions }: Pick<Storyboard, "scenes" | "captions">,
  resolve: SceneResolver,
): PlanIssue[] {
  return scenes.flatMap((s, i) => {
    const def = resolve(s.scene);
    if (!def) return [];
    const during = captions.words.filter(
      (w) => w.endMs > s.startMs && w.startMs < s.endMs,
    );
    const texts = during.map((w) => w.text);
    const landed = cuesOf(s.props)
      .map((cue) => during[findCue(texts, cue)])
      .filter((w) => w !== undefined)
      .sort((a, b) => a.startMs - b.startMs);
    const issue = (message: string): PlanIssue => ({
      path: ["plan", "scenes", i],
      message: `scene ${s.id} (${s.scene}) ${message}`,
    });
    const issues: PlanIssue[] = [];
    const first = landed[0];
    if (def.bare && first && first.startMs - s.startMs > MAX_BARE_MS)
      issues.push(
        issue(
          `is empty for ${seconds(first.startMs - s.startMs)}, until "${first.text}": start it on that word`,
        ),
      );
    const last = landed.at(-1);
    if (last && s.endMs - last.startMs < LANDED_MS)
      issues.push(
        issue(
          `ends ${seconds(s.endMs - last.startMs)} after "${last.text}" lands, too soon to see it: land it earlier, or start the next scene later`,
        ),
      );
    if (!def.moves) {
      const at = [s.startMs, ...landed.map((w) => w.startMs), s.endMs];
      const names = ["it opens", ...landed.map((w) => `"${w.text}"`)];
      const [still, k] = at
        .slice(1)
        .map((ms, n) => [ms - at[n]!, n] as const)
        .reduce((a, b) => (b[0] > a[0] ? b : a));
      if (still > MAX_STILL_MS + CHANGE_MS)
        issues.push(
          issue(
            `changes nothing for ${seconds(still)} after ${names[k]}: land something on a word there, or start the next scene sooner`,
          ),
        );
    }
    return issues;
  });
}

/** The same scene again and again, or what the channel's last videos looked like. */
export function varietyIssues(
  { plan }: Pick<StoryboardOutput, "plan">,
  recent: readonly RecentStoryboard[],
  resolve: SceneResolver,
): PlanIssue[] {
  const issues: PlanIssue[] = [];
  const used = new Map<string, number>();
  plan.scenes.forEach((s, i) => {
    const key = sceneKey(s.scene);
    const times = (used.get(key) ?? 0) + 1;
    used.set(key, times);
    if (times === MAX_SAME_SCENE + 1)
      issues.push({
        path: ["plan", "scenes", i, "scene"],
        message: `scene ${s.id}: ${key} is there more than ${MAX_SAME_SCENE} times in the video: use another scene`,
      });
  });
  const looked = recent
    .slice(0, VARIETY.look)
    .find((v) => plan.look && v.look === plan.look);
  if (looked)
    issues.push({
      path: ["plan", "look"],
      message: `the look ${plan.look} is the one of “${looked.title}”: choose another`,
    });
  const opening = sceneKey(plan.scenes[0]!.scene);
  const opened = recent
    .slice(0, VARIETY.opening)
    .find((v) => v.scenes[0] === opening);
  if (opened)
    issues.push({
      path: ["plan", "scenes", 0, "scene"],
      message: `it opens with ${opening}, as “${opened.title}” did: open with another scene`,
    });
  const [before] = recent;
  const again = [
    ...new Set(
      plan.scenes
        .filter((s) => !resolve(s.scene)?.real)
        .map((s) => sceneKey(s.scene)),
    ),
  ].filter((key) => before?.scenes.includes(key));
  if (before && again.length > VARIETY.sharedScenes)
    issues.push({
      path: ["plan", "scenes"],
      message: `${again.join(", ")} were all in the last video, “${before.title}”: keep at most ${VARIETY.sharedScenes} of them`,
    });
  return issues;
}

/** Keys of a scene's props that hold no words a viewer reads, or none that claim something. */
const NOT_READ = new Set<string>([
  ...VISUAL_KEYS,
  ...CUE_KEYS,
  ...["each", "brief", "instead", "drawing"],
]);
/** What somebody types in them is an example, not a claim. */
const TYPED = ["terminal", "code-snippet"];

function textsOf(props: unknown): string[] {
  if (typeof props === "string") return [props];
  if (Array.isArray(props)) return props.flatMap(textsOf);
  if (typeof props !== "object" || props === null) return [];
  return Object.entries(props).flatMap(([key, value]) =>
    NOT_READ.has(key) ? [] : textsOf(value),
  );
}

const plain = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

/** A number on screen that nobody said nor found, or a quote that is not one (FR-RS-1). */
export function truthIssues(
  { plan }: Pick<StoryboardOutput, "plan">,
  {
    script,
    facts,
    visuals,
  }: Pick<StoryboardInput, "script" | "facts" | "visuals">,
): PlanIssue[] {
  const said = [...script.sections.map((s) => s.text), ...facts].join("\n");
  const known = figuresIn(
    [said, ...visuals.map((v) => v.shows)].join("\n"),
  ).add("1");
  const words = plain(said);
  return plan.scenes.flatMap((s, i) => {
    const key = sceneKey(s.scene);
    if (TYPED.includes(key)) return [];
    const path = ["plan", "scenes", i, "props"];
    const issues: PlanIssue[] = [
      ...new Set(textsOf(s.props).flatMap(numbersIn)),
    ]
      .filter((n) => !known.has(n))
      .map((n) => ({
        path,
        message: `scene ${s.id} shows the number ${n}, which is neither in the script nor in the facts`,
      }));
    const quote =
      key === "quote" ? (s.props as { text?: unknown }).text : undefined;
    if (typeof quote === "string" && !words.includes(plain(quote)))
      issues.push({
        path,
        message: `scene ${s.id} quotes "${quote}": those exact words are neither in the script nor in the facts`,
      });
    return issues;
  });
}
