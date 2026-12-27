import { z } from "zod";
import type { ChannelInput, SceneResolver, Storyboard } from "../src/index.js";

export const uuid = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const bounds = {
  "title-card@1": {
    minMs: 1500,
    maxMs: 4000,
    propsSchema: z.strictObject({ title: z.string().min(1).max(60) }),
  },
  "cta-end@1": {
    minMs: 2500,
    maxMs: 5000,
    propsSchema: z.strictObject({ keyword: z.string().min(1) }),
  },
};
export const resolve: SceneResolver = (ref) =>
  bounds[ref as keyof typeof bounds];

export function storyboard(): Storyboard {
  return {
    schemaVersion: 1,
    channelId: "sandbox",
    language: "en",
    width: 1080,
    height: 1920,
    fps: 30,
    audio: { assetId: uuid(1), durationMs: 6000 },
    captions: {
      style: "default",
      words: [
        { text: "Git", startMs: 0, endMs: 300, highlight: true },
        { text: "stores", startMs: 300, endMs: 700, highlight: false },
        { text: "snapshots", startMs: 700, endMs: 1400, highlight: false },
      ],
    },
    scenes: [
      {
        id: "s1",
        scene: "title-card@1",
        startMs: 0,
        endMs: 3000,
        props: { title: "Git" },
      },
      {
        id: "s2",
        scene: "cta-end@1",
        startMs: 3000,
        endMs: 6000,
        props: { keyword: "GIT" },
      },
    ],
  };
}

export function channelInput(): ChannelInput {
  return {
    slug: "sandbox",
    name: "Sandbox",
    language: "en",
    platforms: ["instagram", "tiktok"],
    brandKit: {
      palette: {
        bg: "#F4F3EF",
        grid: "#E6E4DE",
        fg: "#16181D",
        muted: "#6B6F78",
        card: "#FFFFFF",
        accent: "#3D5AFE",
        accentSoft: "#DDE3FF",
        warn: "#E5484D",
      },
      font: "Inter",
      mono: "JetBrains Mono",
      radius: 28,
      captionStyle: "default",
      logoAssetId: null,
    },
    styleMd: "",
    ctaKeyword: "GIT",
    voice: { source: "library", engine: "kokoro", voice: "af_heart" },
    avatar: null,
    agentOrder: ["claude-cli", "codex-cli"],
    defaultModes: { script: "manual" },
    topicSources: [],
    topicBrief: "",
    drawingsPerVideo: 2,
  };
}
