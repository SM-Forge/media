import { CUE_KEYS, findCue, propsNamed, shownBy, VISUAL_KEYS } from "./cues.js";
import { shownCues } from "./drawing.js";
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
import { isSmallPicture } from "./visuals.js";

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
/** How often one picture may come in a video. */
export const MAX_SAME_PICTURE = 2;
/** V12-36: with enough pictures, at most this share of the scenes shows none. */
const PLAIN_SHARE = 1 / 4;
/** How many scenes a picture carries, about: some are worth a second look, not all. */
const SCENES_A_PICTURE = 1.5;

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
    const landed = shownCues(s)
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
      const gaps = at.slice(1).map((ms, n) => ms - at[n]!);
      const still = Math.max(...gaps);
      const k = gaps.indexOf(still);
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

/**
 * V12-36: too many scenes without anything real, or one picture again and
 * again. What is asked follows what the research found: a subject with few
 * pictures is allowed more plain scenes, and one without any all of them.
 */
export function pictureIssues(
  { plan }: Pick<StoryboardOutput, "plan">,
  visuals: StoryboardInput["visuals"],
  resolve: SceneResolver,
): PlanIssue[] {
  const names = new Map(visuals.map((v, i) => [v.assetId, `v${i + 1}`]));
  const { scenes } = plan;
  const issues: PlanIssue[] = [];
  const shown = scenes.map((s) => new Set(shownBy(s.props)));
  for (const [id, name] of names) {
    const at = scenes.filter((_, i) => shown[i]!.has(id));
    if (at.length > MAX_SAME_PICTURE)
      issues.push({
        path: ["plan", "scenes"],
        message: `${name} is in ${at.map((s) => s.id).join(", ")}: the same picture comes ${MAX_SAME_PICTURE} times at most`,
      });
  }
  const pictures = visuals.filter((v) => v.kind !== "logo").length;
  if (pictures === 0) return issues;
  const itself = scenes.map((s) => resolve(s.scene)?.itself === true);
  const plain = scenes.map(
    (s, i) => !itself[i] && !resolve(s.scene)?.real && shown[i]!.size === 0,
  );
  const share = Math.floor(scenes.length * PLAIN_SHARE);
  const carried =
    Math.round(pictures * SCENES_A_PICTURE) + itself.filter(Boolean).length;
  const most = Math.max(share, scenes.length - carried);
  const without = scenes.filter((_, i) => plain[i]);
  if (without.length > most)
    issues.push({
      path: ["plan", "scenes"],
      message: `${without.length} of the ${scenes.length} scenes show nothing real (${without.map((s) => s.id).join(", ")}): ${most} at most. Give some of them a picture that is about their words, in a card (\`visual\`) or behind them (\`backdrop\`), or, where none is, show another scene there`,
    });
  // Two in a row are for a subject without pictures enough to part them.
  if (most === share)
    scenes.forEach((s, i) => {
      if (i > 0 && plain[i] && plain[i - 1])
        issues.push({
          path: ["plan", "scenes", i],
          message: `scenes ${scenes[i - 1]!.id} and ${s.id} follow each other and neither shows anything real: give one of them a picture, or show another scene there`,
        });
    });
  return issues;
}

/** V12-36: a small picture across the whole frame, where it is blurred. */
export function sharpIssues(
  { plan }: Pick<StoryboardOutput, "plan">,
  visuals: StoryboardInput["visuals"],
  resolve: SceneResolver,
): PlanIssue[] {
  const small = new Map(
    visuals.flatMap((v, i) =>
      isSmallPicture(v) ? [[v.assetId, `v${i + 1}`] as const] : [],
    ),
  );
  return plan.scenes.flatMap((s, i) => {
    const large = resolve(s.scene)?.insets
      ? propsNamed(s.props, "backdrop")
      : shownBy(s.props);
    return [...new Set(large)]
      .filter((id) => small.has(id))
      .map((id) => ({
        path: ["plan", "scenes", i, "props"],
        message: `scene ${s.id} (${s.scene}) shows ${small.get(id)} large, and it is a small picture: put it in a card, or take another`,
      }));
  });
}

/** Keys of a scene's props that hold no words a viewer reads, or none that claim something. */
const NOT_READ = new Set<string>([
  ...VISUAL_KEYS,
  ...CUE_KEYS,
  // `source` is read on its own: it may name a site with a figure in it.
  ...["each", "brief", "instead", "drawing", "source"],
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
    sources,
    visuals,
  }: Pick<StoryboardInput, "script" | "facts" | "sources" | "visuals">,
): PlanIssue[] {
  const said = [...script.sections.map((s) => s.text), ...facts].join("\n");
  const known = figuresIn(
    [said, ...visuals.map((v) => v.shows)].join("\n"),
  ).add("1");
  // The name of a site can hold a figure: it counts where a source is named, nowhere else.
  const inNames = figuresIn(sitesOf({ sources, visuals }).join("\n"));
  const words = plain(said);
  return plan.scenes.flatMap((s, i) => {
    const key = sceneKey(s.scene);
    if (TYPED.includes(key)) return [];
    const path = ["plan", "scenes", i, "props"];
    const issues: PlanIssue[] = [
      ...new Set([
        ...textsOf(s.props)
          .flatMap(numbersIn)
          .filter((n) => !known.has(n)),
        // Those of the scene that would replace a drawing are not on screen.
        ...(key === "drawing" ? [] : propsNamed(s.props, "source"))
          .flatMap(numbersIn)
          .filter((n) => !known.has(n) && !inNames.has(n)),
      ]),
    ].map((n) => ({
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

/** The sites the research read: where its facts were found, and its pages. A file of an app has none. */
export const sitesOf = ({
  sources,
  visuals,
}: Pick<StoryboardInput, "sources" | "visuals">): string[] => [
  ...new Set(
    [
      ...sources,
      ...visuals.filter((v) => v.kind === "page").map((v) => v.source),
    ]
      .filter((s) => /^https?:\/\//.test(s) && URL.canParse(s))
      .map((s) => new URL(s).hostname.replace(/^www\./, "")),
  ),
];

/** From this many letters, a word that a site's name starts or ends with names it. */
const TELLING = 4;

/** "Arab News, 2025" names arabnews.com, "BBC" bbc.co.uk, "World Health Organization" who.int. */
function namesSite(note: string, site: string): boolean {
  const words = plain(note.normalize("NFD").replace(/\p{M}/gu, "")).split(" ");
  const initials = words.map((w) => w[0]).join("");
  // The ending of an address says nothing: "com", "org".
  const parts = site.split(".").slice(0, -1);
  return parts.some(
    (part) =>
      (part.length > 2 && initials.includes(part)) ||
      words.some(
        (w) =>
          w === part ||
          (w.length >= TELLING && (part.startsWith(w) || part.endsWith(w))),
      ),
  );
}

/**
 * V12-44: the source under a number is who says so, not what the number is
 * ("Price of one pixel"). Only a remark: a site's address cannot prove a name
 * wrong ("The World Factbook" on books.google.com, or a name in another
 * script). A quote's may be a speech or a book.
 */
export function sourceIssues(
  { plan }: Pick<StoryboardOutput, "plan">,
  input: Pick<StoryboardInput, "sources" | "visuals">,
): PlanIssue[] {
  const sites = sitesOf(input);
  if (sites.length === 0) return [];
  return plan.scenes.flatMap((s, i) =>
    sceneKey(s.scene) === "quote"
      ? []
      : propsNamed(s.props, "source")
          .filter((note) => !sites.some((site) => namesSite(note, site)))
          .map((note) => ({
            path: ["plan", "scenes", i, "props"],
            message: `scene ${s.id} (${s.scene}) gives "${note}" as its source, and that is no site the research read (${sites.join(", ")}): keep it if it names who says so; if it is what the number is, name the site or the publication, or leave \`source\` out`,
          })),
  );
}
