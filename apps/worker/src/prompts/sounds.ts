import {
  CLOSING_SOUND,
  isBreath,
  SOUND_LEVELS,
  type PlacedSound,
  type PreviewInput,
  type Storyboard,
} from "@media/schema";
import type { BreathWindow } from "../sounds/closing.js";
import type { Candidate } from "../sounds/library.js";
import type { Moment } from "../sounds/moments.js";

const seconds = (ms: number) => (ms / 1000).toFixed(1);

/** Longer than this between two words, the voice left a silence on purpose (the script's `rest`, V12-35). */
const LONG_SILENCE_MS = 1400;

/** What a scene shows, in words: its texts and what its pictures show. */
function shown(
  props: unknown,
  pictures: ReadonlyMap<string, string>,
  key = "",
): string[] {
  if (typeof props === "string") {
    const picture = pictures.get(props);
    if (picture) return [`[${picture}]`];
    return /^#[\da-f]{3,8}$/i.test(props) ? [] : [`${key}: ${props}`];
  }
  if (typeof props !== "object" || props === null) return [];
  return Object.entries(props).flatMap(([k, v]) =>
    // What a drawing is of says more than its lines.
    k === "drawing" || k === "instead"
      ? []
      : shown(v, pictures, Array.isArray(props) ? key : k),
  );
}

/** The levels, in the words an agent chooses by. */
const LEVELS: Record<keyof typeof SOUND_LEVELS, string> = {
  big: "the one strongest hit of the video, one at most",
  strong: "a turn of the story",
  normal: "most moments",
  quiet: "a texture, a place, a small gesture",
};

/**
 * First run (FR-SD-1): which few moments get a sound, and what is heard, in
 * words. The agent never sees the library here, so that it asks for what the
 * moment needs and not for what there is.
 */
export function momentsPrompt(
  input: PreviewInput,
  storyboard: Storyboard,
  most: number,
  breaths: readonly BreathWindow[] = [],
  /** V12-55: what stays of the last version; only the rest is asked for. */
  stays?: {
    /** The scenes that changed. */
    scenes: readonly string[];
    sounds: readonly PlacedSound[];
  },
): string {
  const pictures = new Map(input.visuals.map((v) => [v.assetId, v.shows]));
  const sober = storyboard.sober ?? false;
  const { words } = storyboard.captions;
  const lines = [
    "You are the sound designer of one short vertical video for social media. The voice and the pictures are finished. You decide the few moments where the viewer also hears something, and what.",
    "The bar: every sound belongs to something seen or told at that very moment, and makes it more real. A video with four right sounds beats one with twelve approximate ones. The voice carries the story: a sound never competes with it, and never decorates.",
    "",
    "How to work:",
    "1. Read the whole video below as a viewer who hears it. First, the sounds the voice itself names or tells: what screeches, groans, knocks, rings, is poured, torn or switched on. A viewer who hears the word expects the sound. Then what a film editor would not leave silent: a thing that breaks, falls, starts, stops or arrives; a place that has its own sound; the turn of the story; the very first scene, when it shows a thing that makes a sound.",
    stays
      ? `2. Keep only the best ones: ${most} new at most, at least 2 s apart from one another and from the sounds that are there. None is a fine answer.`
      : `2. Keep the best ones: ${Math.ceil(most * 0.6)} to ${most} for this video, spread over it and at least 2 s apart. Fewer only when nothing else in it makes a sound.`,
    '3. Say what is heard as if you asked a sound recordist for it: the material, the action, its size and its speed. "thin glass cracking slowly under pressure", never "tension", "a dramatic effect" or "innovation". An idea, a feeling or a number has no sound: find the real thing behind it, or leave it silent.',
    "",
    "Rules:",
    "- `scene` is only the id at the start of the scene's line, such as `s17`, never its kind, and `on` is the exact word (or words) of its voice the sound falls on, as written below. When the sound belongs to what is seen as the scene starts, `on` is null.",
    "- `hear`: in English, 4 to 12 words, one sound only: the sound itself, not the story. No music, no voices that say words.",
    '- `names`: 2 to 4 short names, in English, that such a recording could have in a library of sounds: "glass crack", "ice break".',
    "- `shape`: `hit` for one event whose attack falls on the word; `stretch` for something that goes on: rain, an engine, a crowd.",
    "- What goes on in the picture is heard as soon as it is seen: people who clap on screen are never silent. It is a `stretch` with `on` null, even when the voice speaks of it later. The Studio keeps it low while the voice speaks, lets it come up by itself when the voice stops, and ends it with the scene.",
    "- `seconds`: how long we hear it: 0.3 to 2 for a hit, 1.5 to 5 for a `stretch` on a word.",
    `- \`level\`: ${Object.entries(LEVELS)
      .map(([k, v]) => `\`${k}\`, ${v}`)
      .join("; ")}.`,
    // V12-81.
    "- The very start: what is heard there comes from the subject itself, the thing, the animal, the machine or the place this video is about. A sound that only sets a mood, or belongs to where the picture was taken and not to the subject, is wrong there. When the subject has no sound of its own, the video starts on the voice alone.",
    "- Prefer a real, natural recording to an effect made for films. A cartoon sound is only for a video that is meant to be funny.",
    "- Scenes that whip or slide in, and words that land, get their small sounds from the Studio: do not ask for whooshes, clicks or pops of the interface.",
    "- Vary them: no two moments with the same kind of sound, unless the second one answers the first.",
    "- Where nobody speaks for a while, the strongest moment is sinking in, and nothing hides a sound. When that moment has one of its own (a crowd, a place, a machine that starts again), let it be heard through the silence, as a `stretch`: `on` null when the picture shows it, else on the last word before the silence. When it has none, leave it silent.",
    "- `why`: one short, plain sentence for the owner.",
    "- `rationale`: one or two plain sentences on what the sounds bring to this video. No code names.",
  ];
  if (sober)
    lines.push(
      "- This video is about a death or a disaster. The sounds are those of places, machines and things, real and held back, like in a good documentary: they make it true, they do not dramatise it. Never the sound of people being hurt, never a hit made for films.",
    );
  const closing = breaths.find((b) => b.id === CLOSING_SOUND);
  if (closing)
    lines.push(
      `- One extra moment may carry the breath just before the closing words, from ${seconds(closing.start)} to ${seconds(closing.end)} s. Use scene "${CLOSING_SOUND}", on null, shape "stretch", and level "quiet". It does not count towards the limit. Ask for a soft, continuous sound specific to this video's subject or place, without a hit, music or any voices. Leave it out if nothing fits the subject or tone, or if a sound already runs through the breath. Keep the other moments clear of this interval.`,
    );
  const holds = breaths.filter((b) => b !== closing);
  if (holds.length > 0)
    lines.push(
      `- Extra moments may carry the short pauses just before a reveal: ${holds.map((b) => `scene "${b.id}" from ${seconds(b.start)} to ${seconds(b.end)} s`).join(", ")}. For each, on null, shape "stretch", and level "quiet". They do not count towards the limit. Ask for a soft, continuous sound specific to this video's subject or place, without a hit, music or any voices. Leave one out if nothing fits the subject or tone, or if a sound already runs through its pause. Keep the other moments out of ${holds.map((b) => `${seconds(b.start)} to ${seconds(b.ending)} s`).join(" and of ")} only: a sound on the word that ends such an interval, the reveal, is wanted as usual.`,
    );
  const styleMd = input.styleMd.trim();
  if (styleMd)
    lines.push(
      "",
      "The channel's style guide. Take from it only what it says about sound effects and tone:",
      "<style>",
      styleMd,
      "</style>",
    );
  lines.push("", `The video: ${input.title}`);
  for (const s of storyboard.scenes) {
    const said = words
      .map((w, i) => ({ ...w, untilMs: words[i + 1]?.startMs ?? w.endMs }))
      .filter((w) => w.startMs >= s.startMs - 80 && w.startMs < s.endMs - 80)
      .map((w) =>
        w.untilMs - w.endMs > LONG_SILENCE_MS
          ? `${w.text} [nobody speaks until ${seconds(w.untilMs)} s]`
          : w.text,
      )
      .join(" ");
    const seen = shown(s.props, pictures).join("; ").slice(0, 500);
    lines.push(
      `- ${s.id}, ${seconds(s.startMs)} to ${seconds(s.endMs)} s, ${s.scene.split("@")[0]}. Voice: "${said}". On screen: ${seen || "nothing written"}`,
    );
  }
  if (stays) {
    lines.push(
      "",
      stays.scenes.length > 0
        ? `Only these scenes changed: ${stays.scenes.join(", ")}. Ask for moments in them only; the rest of the video has its sounds already.`
        : "No scene changed: ask for no ordinary moment.",
      "These sounds are there and stay, so do not ask for them again, nor for the same kind of sound next to them:",
      ...stays.sounds.map(
        (s) =>
          `- at ${seconds(s.atMs)} s: ${s.hear}${s.chosen === null ? " (the owner silenced it)" : ""}`,
      ),
    );
  }
  if (input.comment !== null)
    lines.push(
      "",
      "The owner asks for this change. It wins over the rules above:",
      input.comment,
    );
  // A comment names what was shown by its kind, which is not an id (V12-59).
  if (/^- At [\d:.]+ \(scene /m.test(input.comment ?? ""))
    lines.push(
      "",
      'In a comment, "scene …" (such as "scene journey@2") is the kind of the scene that was shown, not its id. For each comment you act on, find today\'s scene in the list above, the one whose voice says the quoted words, or else the one at that time, and give its id.',
    );
  return lines.join("\n");
}

/** The code an agent names a candidate by: `m2-c5`. */
export const codeOf = (moment: string, i: number) => `${moment}-c${i + 1}`;

/**
 * Second run: the agent chooses among what the library proposes, or leaves
 * the moment silent. What a title says may be wrong either way (the owner's
 * listening tests, 2026-12-25).
 */
export function choicePrompt(
  moments: readonly Moment[],
  found: Readonly<Record<string, readonly Candidate[]>>,
  {
    again = false,
    kept = [],
  }: {
    /** The second search, for what the first did not find. */
    again?: boolean;
    /** The owner approved these in earlier videos (FR-SD-4). */
    kept?: PreviewInput["kept"];
  } = {},
): string {
  const lines = [
    "You are the sound designer of a short video. For each moment below you asked for a sound, and the library proposes recordings. You cannot hear them: you read their titles, the way they were found, and their lengths. Choose the ones that will really sound like what was asked.",
    "",
    "How the lists were made: `ear` is a program that listened to every recording and compared it with your words, the closest first. It is a good filter, but it confuses sounds that are alike: rain and a flood, a buzz and an engine. `title` were found by their names.",
    "",
    "Rules:",
    "- `moment`: give only the id before the colon in the heading, for example `m1`.",
    "- `sounds`: the codes of up to 3 recordings, the best first. They must all fit: the owner may take the second one instead.",
    "- What counts is what will be heard. A recording of another thing may be right when it makes the same sound: a wet tomato being crushed for an octopus. A title that names the very thing and action asked for is a strong sign.",
    ...(again
      ? ["- This is the second and last search: `instead` is null."]
      : [
          "- `instead`: null when you chose a sound. When none fits, other words for one more search: a sound that would tell the same moment and that a library is more likely to have. Say what makes the noise in it (a heavy metal impact and its ring, for a tank that bursts), not the same words again. Null too when the moment is better silent.",
          '- In `instead`, `hear` and `names` are as you wrote them for the moments. `titles` are for a public collection of plain recordings whose titles name the thing and little else: 3 or 4 of them, in English, one or two common words each, from the closest to the widest: "brake squeal", "train brakes", "tram".',
        ]),
    "- Leave `sounds` empty when none fits. Silence is better than an approximate sound: the wrong material, the wrong size, a machine for an animal, a beep for an instrument.",
    "- `kept` after a recording: the owner approved it in an earlier video, for what is said there. When it fits this moment as well as the others do, it comes first. It is no reason to choose one that does not fit.",
    "- Prefer a natural recording to one designed for horror, magic, science fiction or games, unless the moment is that.",
    "- No recording with people saying words, none of a person or a baby for something that is not one, and no music, unless a single instrument was asked for.",
    "- Some titles are only codes or numbers: choose one only when nothing named fits and the ear put it first or second.",
    "- Never choose the same recording for two moments.",
    "- `why`: a few plain words for the owner: what is heard, or why it stays silent.",
    "",
  ];
  const breathIds = moments.filter((m) => isBreath(m.id)).map((m) => m.id);
  if (breathIds.length > 0)
    lines.push(
      `For ${breathIds.join(" and ")}, choose only a soft continuous recording of this video's subject or place, with no attack, music or voices. If no recording fits, leave sounds empty and instead null.`,
    );
  for (const m of moments) {
    lines.push(
      `## ${m.id}: ${m.hear} (${m.shape === "hit" ? "one event" : "goes on"}, ${m.seconds} s). ${m.why}`,
    );
    for (const [i, c] of (found[m.id] ?? []).entries()) {
      const before = kept.find((k) => k.sound === c.sound);
      lines.push(
        `- ${codeOf(m.id, i)} (${c.by}): ${c.title} | ${c.collection} | ${c.seconds.toFixed(1)} s${before ? ` | kept: ${before.heardAs}` : ""}`,
      );
    }
  }
  return lines.join("\n");
}
