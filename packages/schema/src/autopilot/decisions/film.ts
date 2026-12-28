import { z } from "zod";
import { STEP_LABELS, StepKind } from "../../common.js";
import { Count, kind, Title } from "./kind.js";

// Making a video, and the checks that act (#402).

const BROKEN = {
  black: "The picture is black.",
  silent: "There is no sound.",
  cut_off: "It stops too early.",
  length: "It has the wrong length.",
  size: "It has the wrong size.",
  missing_scene: "A scene is missing.",
} as const;
export const BrokenFilm = z.enum(Object.keys(BROKEN) as [keyof typeof BROKEN]);

const OfStep = z.strictObject({ title: Title, step: StepKind });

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
    z.strictObject({ title: Title, repaired: z.boolean() }),
    ({ title, repaired }) => ({
      text: `Finished “${title}”`,
      why: repaired
        ? "The check found a fault. It was repaired once, and now the check finds nothing."
        : "The check found nothing.",
    }),
  ),
  video_repaired: kind("made", OfStep, ({ title, step }) => ({
    text: `Repairs “${title}”`,
    why: `The check found a fault. This step is made again, once: ${STEP_LABELS[step]}.`,
  })),
  video_left_out: kind("guard", OfStep, ({ title, step }) => ({
    text: `Left out “${title}”`,
    why: `The check still found a fault after one repair. The step: ${STEP_LABELS[step]}.`,
  })),
  video_asked: kind("guard", OfStep, ({ title, step }) => ({
    text: `Did not decide alone about “${title}”`,
    why: `The check found a fault, and it waits for your answer. The step: ${STEP_LABELS[step]}.`,
  })),
  film_blocked: kind(
    "guard",
    z.strictObject({ title: Title, faults: z.array(BrokenFilm).min(1) }),
    ({ title, faults }) => ({
      text: `Did not post “${title}”: the film is broken`,
      why: faults.map((f) => BROKEN[f]).join(" "),
    }),
  ),
};
