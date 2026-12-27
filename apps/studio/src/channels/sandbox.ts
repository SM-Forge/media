import { MAX_DRAWINGS, type ChannelInput } from "@media/schema";
import { eq } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { channel } from "../db/schema.js";

/**
 * The development sandbox channel (V1-11): a placeholder brand made by the
 * agent, so the pipeline can run before the owner sets up a real channel at
 * CP-1. Never used for publishing.
 */
export const SANDBOX_CHANNEL: ChannelInput = {
  slug: "sandbox",
  name: "Sandbox",
  language: "en",
  platforms: ["instagram", "tiktok", "youtube_shorts"],
  brandKit: {
    // A neutral dark theme with one strong accent: readable on phones, clearly not a real brand.
    palette: {
      bg: "#0f1115",
      grid: "#1c2028",
      fg: "#f2f4f8",
      muted: "#8a93a6",
      card: "#181c24",
      accent: "#4fd1c5",
      accentSoft: "#285e61",
      warn: "#f6ad55",
    },
    font: "Inter",
    mono: "JetBrains Mono",
    radius: 16,
    captionStyle: "pop",
    logoAssetId: null,
  },
  styleMd: [
    "# STYLE.md (sandbox placeholder)",
    "",
    "Placeholder rules until a real channel is set up from reference videos.",
    "",
    "## Rules",
    "- Hook in the first 1.5 s, stated as a problem the viewer has.",
    "- Cut or change the visual every 1.5–2.5 s.",
    "- At most 3 caption words on screen at once.",
    "- One idea per video.",
    "",
    "## Never do",
    "- Copy a reference video's script, visuals or wording.",
    "- Show a real person's face, logo or brand.",
    "",
  ].join("\n"),
  ctaKeyword: "SANDBOX",
  voice: { source: "library", engine: "kokoro", voice: "af_heart" },
  avatar: null,
  agentOrder: ["claude-cli", "codex-cli"],
  defaultModes: {},
  topicSources: [{ type: "hacker_news" }],
  topicBrief: "Pipeline test channel: developer tools and the command line.",
  drawingsPerVideo: MAX_DRAWINGS,
};

/** Creates the sandbox channel if it is missing; returns its id. Safe to run again. */
export async function ensureSandbox(db: Db): Promise<string> {
  await db.insert(channel).values(SANDBOX_CHANNEL).onConflictDoNothing({
    target: channel.slug,
  });
  const [row] = await db
    .select({ id: channel.id })
    .from(channel)
    .where(eq(channel.slug, SANDBOX_CHANNEL.slug));
  return row!.id;
}
