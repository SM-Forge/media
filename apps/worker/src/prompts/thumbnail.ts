import { THUMBNAIL_LAYOUTS } from "@media/scenes";
import {
  isDrawing,
  wordsDuring,
  type ThumbnailInput,
  type Visual,
} from "@media/schema";
import { NO_REAL_CHILD } from "./children.js";
import { LANGUAGE_NAMES } from "./publish.js";

/** What the agent sees beside the text, in the order of the images it gets. */
export interface ThumbnailView {
  /** The research's pictures it may use, `v1`, `v2`, …; without a file it is only described. */
  visuals: readonly {
    name: string;
    visual: Visual;
    file?: string | undefined;
    frames?: readonly number[] | undefined;
  }[];
  /** The film's own drawings, by the id of their scene. */
  drawings: readonly { scene: string; file: string }[];
  /** One picture of every scene, in order, six across; undefined when it could not be made. */
  scenes: string | undefined;
}

/** The images in the order the prompt names them. */
export const viewFiles = (view: ThumbnailView): string[] => [
  ...view.visuals.flatMap((v) => (v.file ? [v.file] : [])),
  ...view.drawings.map((d) => d.file),
  ...(view.scenes ? [view.scenes] : []),
];

/** The script sentence by sentence, each a passage of it word for word. */
export const scriptLines = (input: Pick<ThumbnailInput, "script">): string[] =>
  input.script.sections.flatMap((s) =>
    s.text
      .split(/(?<=[.!?…])\s+/)
      .map((l) => l.trim())
      .filter(Boolean),
  );

const numbered = (lines: readonly string[]) =>
  lines.map((l, i) => `${i + 1}. ${l}`);

const layoutLines = () =>
  THUMBNAIL_LAYOUTS.map((l) => {
    const words = l.words
      .map(
        (w) =>
          `${w.title.toLowerCase()} (at most ${w.max} characters${"optional" in w ? ", optional" : ""})`,
      )
      .join("; ");
    const { min, max } = l.pictures;
    const pictures = min === max ? `${min}` : `${min} or ${max}`;
    return `- \`${l.name}\`: ${l.about} Words: ${words}. Pictures: ${pictures}. Settings: ${l.settings.join(", ")}.`;
  });

function viewLines(input: ThumbnailInput, view: ThumbnailView): string[] {
  let image = 0;
  const next = () => (image += 1);
  const lines = view.visuals.map(({ name, visual: v, file, frames }) => {
    const seen = !file
      ? "not to be seen here"
      : `image ${next()}${
          frames
            ? `, six moments of it, three across, at ${frames
                .map((ms) => (ms / (v.durationMs ?? 1)).toFixed(2))
                .join(", ")} of its length (\`moment\`)`
            : ""
        }`;
    return `- \`${name}\` (${v.kind === "video" ? "clip" : "photo or picture"}, ${v.width}×${v.height}; ${seen}): ${v.shows}`;
  });
  for (const d of view.drawings)
    lines.push(
      `- \`drawing ${d.scene}\` (image ${next()}): the film's own drawing in scene ${d.scene}, 1080×1920`,
    );
  if (view.scenes)
    lines.push(
      `- \`frame <scene>\`: a scene of the film as it stands on screen, its own words included, 1080×1920. Image ${next()} shows one frame of each scene, six across, in this order: ${input.plan.scenes.map((s) => s.id).join(", ")}. A frame full of small words is no picture.`,
    );
  return lines.length > 0
    ? lines
    : ["- none: this video has no picture. Use layouts that need none."];
}

/**
 * The thumbnail prompt (V12-100, FR-PL-8). It holds the approved script and
 * plan, the pictures and the owner's comment: no secret, no address.
 */
export function thumbnailPrompt(
  input: ThumbnailInput,
  view: ThumbnailView,
): string {
  const { plan, script, task } = input;
  const language = LANGUAGE_NAMES[input.language];
  const last = script.sections.at(-1)!.text;
  const lines = [
    "You make the thumbnail of one short vertical video (30–90 s) for Instagram, YouTube Shorts and TikTok.",
    "Someone scrolls past a grid of small images, each 120 px wide. Yours has to stop them within half a second, and make them want to know the rest. It never lies about the video.",
    task.type === "variants"
      ? "Write three VARIANTS of the option below, and choose one."
      : "Write THREE options that are really different ideas, not one idea three times, and choose one.",
    "",
    `Title: ${input.title}`,
    `Language: every word on the image is in ${language}.`,
    "",
    "What makes a good one:",
    "- One thought. Find the thing in this story that is absurd, beautiful, unsettling or impossible, and show that. Not the topic: the moment, the contradiction, the number, the culprit.",
    "- Picture and words need each other: together they say what neither says alone. Words that name what the picture shows are wasted. A picture that only illustrates the words is too.",
    '- Two to five words in all, in plain spoken language, as a person would say them. A few words that leave a gap are better than a sentence that closes it. Short words get large, long ones small. No title, no "How …", no "The story of …", no "You won\'t believe".',
    "- It has to be understood by someone who knows nothing about the topic: no names, terms or abbreviations that need the video first.",
    "- One clear subject, large. Crop tightly to what matters: a face, a gesture, the part that breaks. A small object in a wide landscape is nothing at 120 px.",
    "- The three differ in the idea, the layout, the picture and the words. Let one be bold, one quieter, one that nobody expects. Do not use a layout only because it is there: its form has to add to the thought.",
    plan.sober
      ? "- This video is SOBER: people suffered or something serious happened. No joke, no exclamation mark, no wanted poster, no speech bubble, nothing loud. Quiet, exact words; the real picture speaks."
      : "- Humour only as the video itself has it: read the script's tone. Where the script does not joke, neither does the thumbnail, and nobody's misfortune is a joke.",
    "",
    "Rules:",
    "- Only what the script or the facts say: no new claim, no other number. A picture is shown as what it is.",
    `- The video ends with: "${last}" If it leaves an answer to the viewers, no option gives it away. How the story turns out (who won, whether it worked, what the cause was) stays open too: the thumbnail asks, the video answers.`,
    `- ${NO_REAL_CHILD}`,
    "- The words stand in the middle of the image; the subject of a picture goes above them (below them with `place` top). A face or the thing that matters never lies under words.",
    ...(input.recent.length > 0
      ? [
          "- The channel's last thumbnails, newest first. Do not repeat their words or their idea; your CHOICE may not have the layout of the first two:",
          ...input.recent.map(
            (r) => `  - ${r.title}: \`${r.layout}\`, "${r.words.join(" / ")}"`,
          ),
        ]
      : []),
    "",
    "Layouts:",
    ...layoutLines(),
    "",
    "Settings, null where you leave them:",
    `- \`side\`: dark or light, the side of the video's look (${plan.look ?? "the channel's own colours"}); \`paint\`: a flat ground in the video's \`ground\` colour, its \`accent\` colour or the red of an \`alert\`; \`place\`: words at the top or the bottom of the picture; \`font\`: \`sans\` is loud, \`serif\` is quiet and literary.`,
    "- `shade` false: no shade behind the words, only where the picture is empty and calm there. `grey` true: the picture in black and white. `tight` true: nothing outside a crop is shown, and the crop itself is cut to the shape of its place; without it, a tall place also shows what is around the crop. Always for a scan or a film still with a border, a caption or writing at its edge, with a crop well inside the edge. `moment`: the moment of a clip or a drawing, 0 to 1.",
    "- `glyph`: the shape that is filled, repeated or shown. `signs`: what a pattern repeats, such as code, at most 24 characters. `keys`: one to four keys to press, a space between them. `note`: a small line of code or a name above the words.",
    "",
    "Pictures you may use, and no others. Lines on them mark every tenth, thicker in the middle:",
    ...viewLines(input, view),
    "- In `pictures`, `name` is one of the names above (`v3`, `drawing s8`, `frame s2`); `at` is the moment of a frame, 0 to 1, and null for the others; `crop` is the part that matters, from 0 to 1 of the width and the height: all of it is shown, and it fills the place as far as it can. Do not enlarge a small picture much: it blurs.",
    "",
    "In `words`, one entry for each place of the layout; `\\n` breaks a line, and without it the line breaks by itself.",
    "In `facts` and `lines`, the numbers of the facts and of the script's sentences this option rests on; in `scenes`, scenes whose text or code it shows besides its pictures.",
    "`idea`: what the owner calls it, in a few words, in English. `why`: in one line, in English, why it stops someone. `choice`: 1, 2 or 3; `reason`: in one or two sentences, in English and in plain words, why this one and what the others lack.",
  ];
  if (input.styleMd.trim())
    lines.push(
      "",
      "The channel's STYLE.md (for its tone; the rules above win):",
      input.styleMd.trim(),
    );
  lines.push(
    "",
    `Script, "${script.hooks[script.chosenHook]!.text}" is its hook:`,
    ...numbered(scriptLines(input)),
    "",
    "Facts:",
    ...numbered(input.facts),
    "",
    "Scenes, with what is said during each:",
    ...plan.scenes.map(
      (s, i) =>
        `- ${s.id} (${s.scene.split("@")[0]}${isDrawing(s.scene) ? `: ${(s.props as { brief?: string }).brief ?? ""}` : ""}): ${wordsDuring(plan, script, i).join(" ")}`,
    ),
  );
  if (task.type === "variants")
    lines.push(
      "",
      "The option the owner likes, and wants variants of. Keep what makes it this idea; change the words, the crop, the colours, the side or a detail of the layout, so that each variant is a real alternative:",
      JSON.stringify({
        idea: task.of.idea,
        layout: task.of.layout,
        settings: task.of.settings,
        words: task.of.words,
        pictures: task.of.pictures.map((p) => ({
          name: pictureName(p.from, view),
          crop: p.crop,
        })),
      }),
    );
  if (input.comment)
    lines.push(
      "",
      "The owner asked for others with this comment; follow it:",
      input.comment,
    );
  lines.push("", "Answer with the JSON object only.");
  return lines.join("\n");
}

/** What the prompt calls a picture. */
export function pictureName(
  from: Extract<
    ThumbnailInput["task"],
    { type: "variants" }
  >["of"]["pictures"][number]["from"],
  view: Pick<ThumbnailView, "visuals">,
): string {
  if (from.type !== "visual") return `${from.type} ${from.scene}`;
  return (
    view.visuals.find((v) => v.visual.assetId === from.visual)?.name ??
    "a picture that is gone"
  );
}

/** The second look: the agent sees its own options drawn, large and small. */
export function thumbnailCorrection(
  prompt: string,
  {
    previous,
    problems,
    images,
    seen,
  }: {
    previous: unknown;
    problems: readonly string[];
    /** Images before the options' own two. */
    images: number;
    /** False: they could not be drawn. */
    seen: boolean;
  },
): string {
  return [
    prompt,
    "",
    "This was your answer:",
    JSON.stringify(previous),
    ...(seen
      ? [
          "",
          `Now look at it as it is drawn. Image ${images + 1}: options 1, 2 and 3 side by side. Image ${images + 2}: the same at 120 px, as in a phone's grid. Judge them as a stranger who scrolls, one by one:`,
          "- At 120 px: does one see at once what it is, and read every word? Or is it a dark, grey or crowded spot?",
          "- Is the subject large, whole where it has to be, and free of the words? Is a head cut off, or the wrong part shown? Is there an empty or a muddled area? Does a border, a caption or writing of the source show? Correct the crop, set `tight`, take another picture or another moment.",
          "- Do picture and words make one want to know more, or do they only name the topic? Is it a cliché? Would you stop?",
          "- Is it true, and right in tone? Does it give away the answer or the end? Is a real child to be recognised?",
          "- Are the three really different at a glance?",
        ]
      : []),
    ...(problems.length > 0
      ? [
          "",
          "These rules are broken; all have to be right now:",
          ...problems.map((p) => `- ${p}`),
        ]
      : []),
    "",
    "Replace an idea that is weak with a better one; correct what is only drawn badly; leave alone what is good. Then choose again, from what you saw. Answer with the whole JSON object, all three options.",
  ].join("\n");
}
