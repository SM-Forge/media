import {
  ChannelSave,
  fold,
  asLibraryConfig,
  LIBRARY_VOICES,
  type BrandKit,
  type ChannelInput,
  type Language,
} from "@media/schema";

// A channel being edited, in the tabs of its page or in the wizard: what
// belongs to which tab, what is not right yet, and what goes to the Studio.

/** `voiceVersionId`: the saved voice it speaks with (FR-VO-8); null: its own. */
export type ChannelDraft = ChannelInput & { voiceVersionId: string | null };

export const TABS = {
  basics: "Basics",
  brand: "Brand kit",
  avatar: "Avatar",
  voice: "Voice",
  references: "References",
  style: "STYLE.md",
  pipeline: "Pipeline",
  sources: "Topic sources",
  accounts: "Accounts",
  posting: "Posting",
  statistics: "Statistics",
  videos: "Videos",
} as const;
export type Tab = keyof typeof TABS;
export const TAB_IDS = Object.keys(TABS) as Tab[];

/** The tab each setting is edited in. */
export const TAB_OF: Record<keyof ChannelDraft, Tab> = {
  name: "basics",
  slug: "basics",
  language: "basics",
  platforms: "basics",
  ctaKeyword: "basics",
  brandKit: "brand",
  avatar: "avatar",
  voice: "voice",
  voiceVersionId: "voice",
  styleMd: "style",
  agentOrder: "pipeline",
  defaultModes: "pipeline",
  topicSources: "sources",
  topicBrief: "sources",
  drawingsPerVideo: "pipeline",
};
export const tabOfPath = (path: string): Tab =>
  TAB_OF[path.split(".")[0] as keyof ChannelDraft];

/** The settings that differ from the saved ones. */
export const changedKeys = (
  saved: ChannelDraft,
  draft: ChannelDraft,
): (keyof ChannelDraft)[] =>
  (Object.keys(TAB_OF) as (keyof ChannelDraft)[]).filter(
    (k) => JSON.stringify(saved[k]) !== JSON.stringify(draft[k]),
  );

export function toSave({
  voiceVersionId,
  ...input
}: ChannelDraft): ChannelSave {
  return voiceVersionId ? { ...input, voiceVersionId } : input;
}

/** What to do about a field, in place of the schema's own words. */
const FIXES: Record<string, string> = {
  name: "Give the channel a name, of 60 characters at most",
  slug: "A letter first, then lowercase letters, digits and dashes, 40 at most",
  platforms: "Choose at least one",
  ctaKeyword: "2 to 20 capital letters or digits",
  font: "Name a font",
  mono: "Name a font",
  radius: "A whole number from 0 to 80",
  url: "The full address of the feed, such as https://example.org/feed.xml",
  query: "Say what to search for",
};

/** What is not right yet, by the path of its field: `topicSources.1.url`. */
export function problemsOf(draft: ChannelDraft): Map<string, string> {
  const problems = new Map<string, string>();
  for (const issue of ChannelSave.safeParse(toSave(draft)).error?.issues ??
    []) {
    const path = issue.path.map(String);
    problems.set(path.join("."), FIXES[path.at(-1) ?? ""] ?? issue.message);
  }
  return problems;
}

/** The name as it can be in an address: `Rust, en bref` is `rust-en-bref`. */
export const slugOf = (name: string) =>
  fold(name)
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^[^a-z]+/, "")
    .slice(0, 40)
    .replace(/-+$/, "");

/** The first word long enough to be asked for in a comment. */
export const keywordOf = (name: string) =>
  (
    fold(name)
      .split(/[^a-z0-9]+/)
      .find((w) => w.length > 2) ?? ""
  )
    .slice(0, 20)
    .toUpperCase();

/** A voice speaks one language: with another, the first one that speaks it. */
export function inChannelLanguage(
  draft: ChannelDraft,
  language: Language,
): Partial<ChannelDraft> {
  if (language === draft.language) return {};
  // A clone speaks both; a saved voice is for one.
  if (draft.voice.source === "clone") return { language, voiceVersionId: null };
  const { id } = LIBRARY_VOICES.find((v) => v.language === language)!;
  return {
    language,
    voice: asLibraryConfig(id),
    voiceVersionId: null,
  };
}

/** Colours to start from, named after their accent; only the colours are saved. */
export const PALETTES: Record<string, BrandKit["palette"]> = {
  Teal: {
    bg: "#0f1115",
    grid: "#1c2028",
    fg: "#f2f4f8",
    muted: "#8a93a6",
    card: "#181c24",
    accent: "#4fd1c5",
    accentSoft: "#285e61",
    warn: "#f6ad55",
  },
  Purple: {
    bg: "#111318",
    grid: "#1d2129",
    fg: "#f1f3f7",
    muted: "#8a92a3",
    card: "#191d24",
    accent: "#9d8cf0",
    accentSoft: "#3a3360",
    warn: "#f6ad55",
  },
  Green: {
    bg: "#f6f4ef",
    grid: "#e7e4dc",
    fg: "#17181c",
    muted: "#6c6f77",
    card: "#ffffff",
    accent: "#16a34a",
    accentSoft: "#d6f5e0",
    warn: "#e5484d",
  },
  Orange: {
    bg: "#14110f",
    grid: "#231e1a",
    fg: "#f6efe7",
    muted: "#a39686",
    card: "#1e1a16",
    accent: "#ff7a45",
    accentSoft: "#5a2c1a",
    warn: "#ffd166",
  },
};
