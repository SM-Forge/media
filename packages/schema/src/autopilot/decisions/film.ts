import { z } from "zod";
import { STEP_LABELS, StepKind } from "../../common.js";
import { BrokenFilm, FILM_BREAKS } from "../../film-checks.js";
import { Count, kind, Title } from "./kind.js";

// Making a video, and the checks that act (#402).

/** What the check found, first things first; a check with more to say has one cause. */
const Fault = z.string().transform((t) => t.slice(0, 300));
const ofSteps = {
  title: Title,
  /** Made again, or to be made again. */
  steps: z.array(StepKind).min(1),
  fault: Fault,
};
const named = (steps: readonly StepKind[]) =>
  `${steps.length === 1 ? "The step" : "The steps"}: ${steps.map((s) => STEP_LABELS[s]).join(", ")}.`;

export const filmDecisions = {
  video_started: kind(
    "made",
    z.strictObject({ title: Title, today: Count, dailyMax: Count }),
    ({ title, today, dailyMax }) => ({
      text: `Started “${title}”`,
      why: `Nothing held it back. It is number ${today} of at most ${dailyMax} today, over all channels.`,
    }),
  ),
  video_made: kind(
    "made",
    z.strictObject({
      title: Title,
      repaired: z.boolean(),
      /** The owner said yes to it with its fault. */
      accepted: z.literal(true).optional(),
      /** Its film was made before the checks, and the owner said yes. */
      unchecked: z.literal(true).optional(),
    }),
    ({ title, repaired, accepted, unchecked }) => ({
      text: `Finished “${title}”`,
      why: unchecked
        ? "Its film was not checked, and you approved it."
        : accepted
          ? "The check found a fault, and you approved it as it is."
          : repaired
            ? "The check found a fault. It was repaired once, and now the check finds nothing."
            : "The check found nothing.",
    }),
  ),
  video_repaired: kind(
    "made",
    z.strictObject(ofSteps),
    ({ title, steps, fault }) => ({
      text: `Repairs “${title}”`,
      why: `The check found: ${fault} It is repaired once. ${named(steps)}`,
    }),
  ),
  video_left_out: kind(
    "guard",
    z.strictObject(ofSteps),
    ({ title, steps, fault }) => ({
      text: `Left out “${title}”`,
      why: `After one repair the check still found: ${fault} ${named(steps)}`,
    }),
  ),
  video_asked: kind(
    "guard",
    z.strictObject({ ...ofSteps, repaired: z.boolean() }),
    ({ title, steps, fault, repaired }) => ({
      text: `Did not decide alone about “${title}”`,
      why: `${repaired ? "After one repair the check still found" : "The check found"}: ${fault} It waits for your answer. ${named(steps)}`,
    }),
  ),
  /** The research is done, and nothing is written yet. */
  sources_asked: kind(
    "guard",
    z.strictObject({ title: Title, why: z.enum(["contradict", "unclear"]) }),
    ({ title, why }) => ({
      text: `Did not decide alone about “${title}”`,
      why: `${
        why === "contradict"
          ? "Its sources contradict each other on the main point."
          : "It is not clear whether its sources agree on the main point."
      } Nothing is written before you decide.`,
    }),
  ),
  film_unchecked: kind(
    "guard",
    z.strictObject({ title: Title }),
    ({ title }) => ({
      text: `Did not decide alone about “${title}”`,
      why: "Its film was made by a worker that could not check it yet, so nobody knows whether it is broken. It waits for your answer.",
    }),
  ),
  film_blocked: kind(
    "guard",
    z.strictObject({ title: Title, faults: z.array(BrokenFilm).min(1) }),
    ({ title, faults }) => ({
      text: `Did not post “${title}”: the film is broken`,
      why: faults.map((f) => FILM_BREAKS[f]).join(" "),
    }),
  ),
};
