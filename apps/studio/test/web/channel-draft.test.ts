import { expect, test } from "vitest";
import {
  changedKeys,
  inChannelLanguage,
  keywordOf,
  problemsOf,
  slugOf,
  tabOfPath,
  toSave,
  type ChannelDraft,
} from "../../src/web/channel-draft.js";
import { NEW_CHANNEL } from "../../src/web/channel-form.js";

const draft: ChannelDraft = {
  ...NEW_CHANNEL,
  name: "Rust",
  slug: "rust",
  ctaKeyword: "RUST",
  voiceVersionId: null,
};

test("a name gives a slug and a keyword that are allowed, or none", () => {
  expect(slugOf("Rust, en bref !")).toBe("rust-en-bref");
  expect(slugOf("60 secondes d'été")).toBe("secondes-d-ete");
  expect(slugOf(`${"a".repeat(39)} long`)).toBe("a".repeat(39));
  expect(slugOf("你好")).toBe("");
  expect(keywordOf("Le Shell")).toBe("SHELL");
  expect(keywordOf("à la")).toBe("");
});

test("problems come by field, in words that say what to do", () => {
  expect(problemsOf(draft).size).toBe(0);
  const problems = problemsOf({
    ...draft,
    brandKit: { ...draft.brandKit, font: "", radius: 99 },
    topicSources: [
      { type: "hacker_news" },
      { type: "youtube_search", query: "" },
    ],
  });
  expect(Object.fromEntries(problems)).toEqual({
    "brandKit.font": "Name a font",
    "brandKit.radius": "A whole number from 0 to 80",
    "topicSources.1.query": "Say what to search for",
  });
  expect([...problems.keys()].map(tabOfPath)).toEqual([
    "brand",
    "brand",
    "sources",
  ]);
});

test("only a saved voice is sent as one", () => {
  expect(toSave(draft)).not.toHaveProperty("voiceVersionId");
  const id = "00000000-0000-4000-8000-000000000001";
  expect(toSave({ ...draft, voiceVersionId: id }).voiceVersionId).toBe(id);
  expect(changedKeys(draft, { ...draft, voiceVersionId: id })).toEqual([
    "voiceVersionId",
  ]);
});

test("another language brings a voice that speaks it; a clone speaks both", () => {
  expect(inChannelLanguage(draft, "en")).toEqual({});
  expect(inChannelLanguage(draft, "fr").voice).toMatchObject({
    voice: "ff_siwis",
  });
  const voice = {
    source: "clone" as const,
    engine: "chatterbox",
    sampleAssetIds: ["00000000-0000-4000-8000-000000000001"],
  };
  expect(inChannelLanguage({ ...draft, voice }, "fr")).toEqual({
    language: "fr",
    voiceVersionId: null,
  });
});
