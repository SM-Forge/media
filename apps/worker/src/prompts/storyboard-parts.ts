import type { CatalogueEntry } from "@media/scenes";
import {
  isDrawing,
  wordsDuring,
  type ReadStoryboard,
  type StoryboardInput,
  type StoryboardOutline,
} from "@media/schema";
import { storyboardPrompt, type VisualPicture } from "./storyboard.js";

// V12-68: the storyboard in parts. Both prompts start as the one of the whole.

export function outlinePrompt(prompt: string): string {
  return [
    prompt,
    "",
    "This storyboard is made in two steps, and this is the first: only its outline. Every rule above about the look, the rhythm, the sides, the pictures and the choice of scenes is yours to keep, for the whole video; nobody can repair them after you.",
    "Choose the look, the rhythm, and for each scene its kind, the word it starts on, its side, its pictures, its few words on screen and its part in the rhythm.",
    "Do not write any props, and do not work them out: no word a part lands on, no place on a picture, no label's text to the letter. Others write them next, from your outline. Be short.",
    "Give all the scenes in script order.",
  ].join("\n");
}

const seconds = (ms: number) => (ms / 1000).toFixed(1);

/** The outline as every group reads it, with the words spoken during each scene. */
function outlineLines(
  outline: StoryboardOutline,
  read: ReadStoryboard,
  { script }: Pick<StoryboardInput, "script">,
): string[] {
  const { plan } = read.output;
  return outline.scenes.map((s, i) => {
    const { startMs, endMs } = read.composed.storyboard.scenes[i]!;
    return [
      `${i + 1}. ${s.scene}, ${s.side}, section ${s.section}, ${seconds(startMs)}–${seconds(endMs)} s, while the voice says "${wordsDuring(plan, script, i).join(" ")}".`,
      `Pictures: ${s.pictures.join(", ") || "none"}.`,
      ...(s.words ? [`On screen: ${s.words}.`] : []),
      `Part: ${s.part}`,
    ].join(" ");
  });
}

/** What one group is asked: the scenes from `first` to `last`, by number. */
export function groupPrompt(
  input: StoryboardInput,
  catalogue: readonly CatalogueEntry[],
  pictures: readonly VisualPicture[],
  outline: StoryboardOutline,
  read: ReadStoryboard,
  { first, last }: { first: number; last: number },
): string {
  const own = outline.scenes.slice(first - 1, last);
  // A drawing names any scene that can take its place.
  const kinds = own.some((s) => isDrawing(s.scene))
    ? catalogue
    : catalogue.filter((c) => own.some((s) => s.scene === c.scene));
  return [
    storyboardPrompt(input, kinds, pictures),
    "",
    "This storyboard is made in two steps, and the first is done: its outline, for the whole video.",
    `Look: ${outline.look}${outline.sober ? ", sober" : ""}. Rhythm: ${outline.rhythm}`,
    ...outlineLines(outline, read, input),
    "",
    `You write the scenes ${first} to ${last} only. The others are written by others at this moment, from the same outline. Only what your scenes need is listed above: their kinds of scene, and the files of their pictures.`,
    "The outline stays as it is: the kind of each scene, its first word, its side and its pictures. Do not plan it again. Write the props that make each of your scenes the best it can be in its place: every word something lands on is one of the words spoken during that scene, exactly as written. Show the pictures the outline gives the scene, and no other. What is on screen may be worded better, and never says what a neighbour already says.",
    `Return each of your scenes once, with its \`number\` in the outline and its \`props\`${input.presenter ? ", and its `presenter`" : ""}.`,
  ].join("\n");
}
