import {
  chosenThumbnail,
  isStepOn,
  latestSteps,
  narration,
  ScriptOutput,
  STEP_KINDS,
  ThumbnailOutput,
  type Step,
  type StepKind,
  type ThumbnailOption,
  type VideoDetail,
} from "@media/schema";

// What the pages ask about a video's thumbnail (V12-101, FR-PL-1).

/**
 * The chosen thumbnail of an entry of the Videos list or the calendar, as a
 * JPEG; null for a video without one, which looks as before the step.
 */
export function thumbnailOf(entry: object): string | null {
  const id =
    "thumbnailAssetId" in entry ? (entry.thumbnailAssetId as unknown) : null;
  return typeof id === "string" ? id : null;
}

/** The option the video goes out with; undefined without the step, or with a plain title card. */
export function chosenOf(video: VideoDetail): ThumbnailOption | undefined {
  if (!isStepOn("thumbnail")) return undefined;
  const [step] = video.steps
    .filter((s) => s.kind === "thumbnail" && s.status === "approved")
    .sort((a, b) => b.version - a.version);
  const output = ThumbnailOutput.safeParse(step?.output).data;
  return output && chosenThumbnail(output);
}

/** The steps to list: a video that was past its film before the thumbnail step came does not miss it. */
export function stepsOf(video: VideoDetail): readonly StepKind[] {
  const has = (kind: StepKind) => video.steps.some((s) => s.kind === kind);
  const past =
    video.status === "done" ||
    has("publish_pack") ||
    video.steps.some((s) => s.kind === "final" && s.status === "approved");
  return has("thumbnail") || !past
    ? STEP_KINDS
    : STEP_KINDS.filter((kind) => kind !== "thumbnail");
}

const scriptOf = (value: unknown) => ScriptOutput.safeParse(value).data;

/**
 * What became of the script since the thumbnail was made: null when it is the
 * same, else its version and the first line the option uses that it no longer
 * says. The Studio decides whether the step is out of date; this only says why.
 */
export function scriptSince(
  video: VideoDetail,
  step: Step,
  option: ThumbnailOption | undefined,
): { version: number; gone: string | null } | null {
  const script = latestSteps(video.steps).find((s) => s.kind === "script");
  const now = scriptOf(script?.output);
  const before = scriptOf((step.input as { script?: unknown } | null)?.script);
  if (!script || !now || !before) return null;
  const said = narration(now);
  if (said === narration(before)) return null;
  return {
    version: script.version,
    gone: option?.uses.lines.find((line) => !said.includes(line)) ?? null,
  };
}
