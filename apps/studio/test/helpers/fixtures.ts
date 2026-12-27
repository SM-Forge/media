import type { ChannelInput } from "@media/schema";
import type { channel } from "../../src/db/schema.js";

export function channelInput(slug = "dev-shorts"): typeof channel.$inferInsert {
  const input: Omit<ChannelInput, "topicSources"> = {
    slug,
    name: "Dev Shorts",
    language: "en",
    platforms: ["instagram", "tiktok"],
    brandKit: {
      palette: {
        bg: "#0b0d10",
        grid: "#1b1f24",
        fg: "#f5f7fa",
        muted: "#8b949e",
        card: "#161b22",
        accent: "#7ee787",
        accentSoft: "#2ea043",
        warn: "#f0883e",
      },
      font: "Inter",
      mono: "JetBrains Mono",
      radius: 16,
      captionStyle: "pop",
      logoAssetId: null,
    },
    styleMd: "",
    ctaKeyword: "GIT",
    voice: { source: "library", engine: "kokoro", voice: "af_heart" },
    avatar: null,
    agentOrder: ["claude-cli", "codex-cli"],
    defaultModes: {},
    topicBrief: "",
    drawingsPerVideo: 2,
  };
  return input;
}
