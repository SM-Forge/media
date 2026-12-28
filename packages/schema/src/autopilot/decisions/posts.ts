import { z } from "zod";
import { Platform, PLATFORM_LABELS } from "../../common.js";
import { kind, Time, Title } from "./kind.js";

// The one yes, and what goes out (#401).

const Titled = z.strictObject({ title: Title });

export const postDecisions = {
  approved: kind("you", Titled, ({ title }) => ({
    text: `Said yes to “${title}”`,
    why: "The film, the cover, the texts and the hour are approved together.",
  })),
  declined: kind("you", Titled, ({ title }) => ({
    text: `Said no to “${title}”`,
    why: "It does not go out. The video stays.",
  })),
  told: kind(
    "tell",
    z.strictObject({ title: Title, goesOut: Time }),
    ({ title, goesOut }, when) => ({
      text: `Told you about “${title}”`,
      why: `It goes out ${when(goesOut)} unless you stop it.`,
    }),
  ),
  not_told: kind("guard", Titled, ({ title }) => ({
    text: `Did not let “${title}” go out by itself`,
    why: "The message to you did not arrive. It waits for your yes.",
  })),
  posted: kind(
    "post",
    z.strictObject({
      title: Title,
      platforms: z.array(Platform).min(1),
      approved: z.boolean(),
    }),
    ({ title, platforms, approved }) => ({
      text: `Posted “${title}”`,
      why: `On ${platforms.map((p) => PLATFORM_LABELS[p]).join(", ")}. ${approved ? "You said yes." : "You did not stop it."}`,
    }),
  ),
};
