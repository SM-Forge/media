import { isDeepStrictEqual } from "node:util";
import {
  chosenThumbnail,
  narration,
  type StepKind,
  type ThumbnailInput,
  type ThumbnailOutput,
} from "@media/schema";

/**
 * FR-PL-6: the parts of a step's input that come from the steps before it.
 * Everything else in an input (the channel's settings, version numbers,
 * comments, the memory of other videos) is left out on purpose: none of it
 * starts a redo. A new field of an input belongs here when it comes from
 * another step; a test asks for that choice.
 */
export const STEP_USES: Readonly<Record<StepKind, readonly string[]>> = {
  topic: [],
  research: ["title", "topic"],
  script: ["title", "brief"],
  storyboard: ["script", "visuals", "facts", "sources"],
  voice: ["text", "beats", "lines"],
  preview: ["title", "plan", "script", "voice", "visuals"],
  // Only what the chosen option uses counts: `thumbnailFits`.
  thumbnail: ["title", "script", "plan", "visuals", "facts"],
  final: ["plan", "script", "voice", "visuals", "sounds"],
  publish_pack: ["title", "script", "credits", "cover"],
};

/** As the database gives it back: no `undefined`, no order of keys. */
const saved = (value: unknown): unknown =>
  value === undefined ? undefined : JSON.parse(JSON.stringify(value));

/**
 * Whether a step would be made from the same things now as when it was made.
 * An input in another format is not the same: when in doubt, it is made again.
 */
export function usesTheSame(
  kind: StepKind,
  made: unknown,
  now: unknown,
): boolean {
  if (!isRecord(made) || !isRecord(now)) return false;
  return STEP_USES[kind].every((part) =>
    isDeepStrictEqual(saved(made[part]), saved(now[part])),
  );
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

type ThumbnailParts = Pick<
  ThumbnailInput,
  "script" | "plan" | "visuals" | "facts"
>;

/**
 * FR-PL-6 for a thumbnail (V12-99): whether what its chosen option says and
 * shows is the same now as when it was made. Any other change leaves it.
 */
export function thumbnailFits(
  output: ThumbnailOutput,
  made: ThumbnailParts,
  now: ThumbnailParts,
): boolean {
  const option = chosenThumbnail(output);
  if (!option) return true;
  const scenes = new Set(option.uses.scenes);
  const visuals = new Set<string>();
  for (const { from } of option.pictures)
    if (from.type === "visual") visuals.add(from.visual);
    else scenes.add(from.scene);
  const said = narration(now.script);
  const scene = ({ plan }: ThumbnailParts, id: string) => {
    const at = plan.scenes.find((s) => s.id === id);
    return at && saved([plan.look, at.side, at.scene, at.props]);
  };
  const visual = ({ visuals }: ThumbnailParts, id: string) =>
    saved(visuals.find((v) => v.assetId === id));
  const same = (before: unknown, after: unknown) =>
    before !== undefined && isDeepStrictEqual(before, after);
  return (
    (made.plan.sober ?? false) === (now.plan.sober ?? false) &&
    option.uses.facts.every((fact) => now.facts.includes(fact)) &&
    option.uses.lines.every((line) => said.includes(line)) &&
    [...scenes].every((id) => same(scene(made, id), scene(now, id))) &&
    [...visuals].every((id) => same(visual(made, id), visual(now, id)))
  );
}
