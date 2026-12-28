import { z } from "zod";
import { Platform, PLATFORM_LABELS } from "../../common.js";
import { YesReason } from "../one-yes.js";
import { kind, Time, Title } from "./kind.js";

// The one yes, and what goes out (#401).

const Titled = z.strictObject({ title: Title });

/** Also what the page says. */
export const YES_WHY: Record<YesReason, string> = {
  mode: "Without your yes it does not go out.",
  first:
    "It is one of the first videos of this channel, so it waits for your yes.",
  off: "The Autopilot of this channel was switched off, so it waits for your yes.",
  changed: "It has changed since, so it asks again.",
  not_told:
    "The message to you did not arrive in time, so it does not go out by itself.",
  missed: "It was not finished in time for its hour.",
  no_hour: "The channel has no free hour for it.",
};

export const postDecisions = {
  approved: kind("you", Titled, ({ title }) => ({
    text: `Said yes to “${title}”`,
    why: "The film, the cover, the texts and the hour are approved together.",
  })),
  declined: kind("you", Titled, ({ title }) => ({
    text: `Said no to “${title}”`,
    why: "It does not go out. The video stays, and its hour stays empty.",
  })),
  changing: kind("you", Titled, ({ title }) => ({
    text: `Changes “${title}”`,
    why: "It is back at its film, and its hour is kept. Once it is finished again, it asks again.",
  })),
  /** Not for each video of a channel that always waits: only where it was not to be expected. */
  yes_needed: kind(
    "guard",
    z.strictObject({ title: Title, why: YesReason }),
    ({ title, why }) => ({
      text: `“${title}” waits for your yes`,
      why: YES_WHY[why],
    }),
  ),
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
