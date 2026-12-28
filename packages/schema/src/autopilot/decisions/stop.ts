import { z } from "zod";
import { Count, kind, Nothing, plural } from "./kind.js";

// The one Stop and the pause (#397). Without a channel: for all of them.

export const stopDecisions = {
  stopped: kind(
    "you",
    z.strictObject({
      /** Posts that a platform has not given back. */
      left: Count,
    }),
    ({ left }) => ({
      text: "Stopped it",
      why: left
        ? `Nothing new starts or goes out. ${plural(left, "post")} could not be taken back.`
        : "Nothing new starts or goes out.",
    }),
  ),
  resumed: kind("you", Nothing, () => ({
    text: "Let it go on",
    why: "The modes and settings are as before.",
  })),
  paused: kind(
    "guard",
    z.strictObject({ failures: Count }),
    ({ failures }) => ({
      text: "Paused itself",
      why: `${plural(failures, "video")} in a row could not be finished. It makes no more until you say so.`,
    }),
  ),
};
