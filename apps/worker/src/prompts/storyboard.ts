import type { CatalogueEntry } from "@media/scenes";
import {
  EXPRESSIONS,
  PRESENTER_POSES,
  WORDS_PER_SECOND,
  type StoryboardInput,
} from "@media/schema";

/**
 * The storyboard prompt (PRD FR-SB-1, FR-SB-2; ADR-M10). The agent sees the
 * scene catalogue (key@version, description, bounds, props as JSON Schema),
 * never scene code, and plans scenes against the approved script's sections.
 */
export function storyboardPrompt(
  input: StoryboardInput,
  catalogue: readonly CatalogueEntry[],
): string {
  const sections = input.script.sections.map((s, i) => ({
    section: i,
    kind: s.kind,
    text: s.text,
    estimatedMs: Math.round(
      (s.text.split(/\s+/).filter(Boolean).length / WORDS_PER_SECOND) * 1000,
    ),
  }));
  const lines = [
    "You are the storyboard step of a pipeline that makes one short vertical video (1080×1920, 30 fps) for a social-media channel.",
    "Plan the scenes shown while the voice-over below is spoken.",
    "",
    "Rules:",
    "- Use only scenes from the catalogue below, by their exact `key@version`. Never invent a scene, and never write code.",
    "- `plan.scenes` follow the script's sections in order. Every section gets at least one scene; a scene's `section` is the index of the section it is shown during.",
    "- Each scene's `durationMs` is your estimate (the voice sets the real times later). Keep it within the scene's minMs–maxMs, and let the scenes of a section add up to about the section's `estimatedMs`.",
    "- Each scene's `props` must validate against that scene's props JSON Schema. Write all on-screen text in the script's language and take it from the script; never add a number that is not in the script.",
    `- \`plan.schemaVersion\` is 1, \`plan.channelId\` is "${input.channelId}", \`plan.language\` is "${input.language}", \`plan.captions.style\` is "${input.captionStyle}". Leave out \`music\`.`,
    "- Scene ids are unique, for example `s1`, `s2`.",
    "- Show a keyword, a comment box or a message being sent only when the last section asks viewers to comment a keyword in capitals. Otherwise the last scene carries its question or its thought, whatever the channel's style says about the call to action.",
    "- When no scene fits a moment, use the closest one in that section and add a `sceneRequests` entry: a description of the scene that is missing (what it shows and how it moves), the `closestScene` you used and its `section`. Otherwise `sceneRequests` is empty.",
    "- `rationale`: why these scenes tell this script well.",
  ];
  if (input.presenter)
    lines.push(
      "- The channel's presenter is on screen for the whole video, at the bottom, below your scenes. Plan the scenes for the area above it; there are no avatar scenes.",
      `- Give every scene \`presenter: {pose, expression}\`: what the presenter does while it shows. Poses: ${PRESENTER_POSES.join(", ")}. Expressions: ${EXPRESSIONS.join(", ")}. Match the words: point-content when the scene shows the thing being said, point-up to call attention, present to introduce or compare, hands-up for a win, shrug or worried for a problem, chin or thinking for a question, thumbs-up for the result, wave for a greeting or the call to action. Vary them: the same pose twice in a row only when the moment calls for it.`,
    );
  else if (input.avatar)
    lines.push(
      "- The channel has an avatar, its presenter: the catalogue's avatar scenes show it talking. Use them where a presenter speaking to the viewer helps, such as the hook or the call to action, not for every section.",
    );
  if (input.styleMd.trim())
    lines.push(
      "",
      "The channel's STYLE.md (follow its rules on pacing and visuals):",
      input.styleMd.trim(),
    );
  lines.push(
    "",
    "Script sections (JSON):",
    JSON.stringify(sections, null, 2),
    "",
    "Scene catalogue (JSON):",
    JSON.stringify(catalogue, null, 2),
  );
  if (input.comment)
    lines.push(
      "",
      "The owner asked for a new version with this comment; follow it:",
      input.comment,
    );
  lines.push("", "Answer with the JSON object only.");
  return lines.join("\n");
}
