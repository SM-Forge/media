import { z } from "zod";
import { PLATFORM_LABELS, STEP_LABELS, StepKind } from "../../common.js";
import { PostingPlatform } from "../../posting.js";
import { Count, kind, Nothing, plural, Title } from "./kind.js";

// The one Stop and the pause (#397). Without a channel: for all of them.

export const stopDecisions = {
  stopped: kind("you", Nothing, () => ({
    text: "Stopped it",
    why: "Nothing new starts or goes out. What was being made at that moment ends, and nothing follows it.",
  })),
  /** After a Stop: what a platform had already and did not give back. */
  posts_left: kind(
    "guard",
    z.strictObject({
      posts: z
        .array(z.strictObject({ title: Title, platform: PostingPlatform }))
        .min(1),
    }),
    ({ posts }) => ({
      text: `Could not take back ${plural(posts.length, "post")}`,
      why: `${posts.map((p) => `“${p.title}” on ${PLATFORM_LABELS[p.platform]}`).join(", ")}. The Studio goes on trying.`,
    }),
  ),
  resumed: kind("you", Nothing, () => ({
    text: "Let it go on",
    why: "The modes and settings are as before.",
  })),
  video_failed: kind(
    "guard",
    z.strictObject({ title: Title, step: StepKind }),
    ({ title, step }) => ({
      text: `Could not finish “${title}”`,
      why: `This step failed after its own new tries: ${STEP_LABELS[step]}.`,
    }),
  ),
  paused: kind(
    "guard",
    z.strictObject({ failures: Count }),
    ({ failures }) => ({
      text: "Paused itself",
      why: `${plural(failures, "video")} in a row failed, or still had a fault after the repair. It makes no more until you say so.`,
    }),
  ),
};
