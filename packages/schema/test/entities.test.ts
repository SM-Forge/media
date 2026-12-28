import { describe, expect, test } from "vitest";
import {
  ALL_STEP_KINDS,
  ASSET_TTL,
  AssetCreateRequest,
  Channel,
  ChannelInput,
  ClaimedJob,
  CompleteRequest,
  DEFAULT_SETTINGS,
  FailRequest,
  GateAction,
  isLanguage,
  JobPayload,
  LANGUAGES,
  PublishPackOutput,
  ResearchBrief,
  ScriptOutput,
  Settings,
  STEP_KINDS,
  STEP_OUTPUTS,
  Step,
  TopicInput,
  TopicSource,
  VideoCreate,
  appRepoProblem,
  VoiceConfig,
} from "../src/index.js";
import { channelInput, uuid } from "./fixtures.js";

describe("vocabulary", () => {
  test("a channel language is en or fr (PRD FR-CH-1)", () => {
    expect(LANGUAGES).toEqual(["en", "fr"]);
    expect(isLanguage("fr")).toBe(true);
    expect(isLanguage("de")).toBe(false);
  });
  test("steps run in the PRD FR-PL-1 order and each has an output schema", () => {
    expect(STEP_KINDS).toEqual([
      "topic",
      "research",
      "script",
      "storyboard",
      "voice",
      "preview",
      "thumbnail",
      "final",
      "publish_pack",
    ]);
    expect(Object.keys(STEP_OUTPUTS)).toEqual([...ALL_STEP_KINDS]);
  });
  test("asset kinds map to the TRD §9 TTL classes", () => {
    expect(ASSET_TTL.voice_sample).toBe("keep");
    expect(ASSET_TTL.frames).toBe("14d");
    expect(ASSET_TTL.publish_pack).toBe("60d");
  });
});

describe("Channel (PRD FR-CH-1)", () => {
  test("a valid channel passes; an id and archivedAt complete it", () => {
    expect(ChannelInput.safeParse(channelInput()).success).toBe(true);
    expect(
      Channel.safeParse({
        ...channelInput(),
        id: uuid(2),
        archivedAt: null,
        deletingAt: null,
        voiceVersionId: null,
      }).success,
    ).toBe(true);
  });
  test.each([
    ["two languages", { language: "en,fr" }],
    ["no platform", { platforms: [] }],
    ["duplicate platforms", { platforms: ["tiktok", "tiktok"] }],
    ["unknown platform", { platforms: ["myspace"] }],
    ["bad slug", { slug: "Sandbox Channel" }],
    ["lowercase CTA keyword", { ctaKeyword: "git" }],
    ["empty agent order", { agentOrder: [] }],
    ["duplicate agents", { agentOrder: ["claude-cli", "claude-cli"] }],
    ["an avatar in v1", { avatar: { look: "x" } }],
    [
      "bad colour",
      {
        brandKit: {
          ...channelInput().brandKit,
          palette: { ...channelInput().brandKit.palette, bg: "red" },
        },
      },
    ],
    ["unknown step mode", { defaultModes: { script: "sometimes" } }],
  ])("rejects %s", (_name, patch) => {
    expect(
      ChannelInput.safeParse({ ...channelInput(), ...patch }).success,
    ).toBe(false);
  });
  test("voice: a library voice or the owner's clone with samples (FR-VO-1)", () => {
    expect(
      VoiceConfig.safeParse({
        source: "clone",
        engine: "x",
        sampleAssetIds: [uuid(3)],
      }).success,
    ).toBe(true);
    expect(
      VoiceConfig.safeParse({
        source: "clone",
        engine: "x",
        sampleAssetIds: [],
      }).success,
    ).toBe(false);
    // FR-VO-4 (V1-27b): how an English clone is delivered.
    for (const delivery of ["native", "clone"])
      expect(
        VoiceConfig.safeParse({
          source: "clone",
          engine: "chatterbox",
          sampleAssetIds: [uuid(3)],
          delivery,
        }).success,
      ).toBe(true);
    expect(
      VoiceConfig.safeParse({
        source: "clone",
        engine: "chatterbox",
        sampleAssetIds: [uuid(3)],
        delivery: "accent",
      }).success,
    ).toBe(false);
  });
  test("topic sources are typed (FR-TP-2); subreddits are gone (V11-01d)", () => {
    expect(
      TopicSource.safeParse({ type: "youtube_search", query: "rust" }).success,
    ).toBe(true);
    expect(
      TopicSource.safeParse({ type: "subreddit", name: "programming" }).success,
    ).toBe(false);
    expect(
      TopicSource.safeParse({ type: "rss", url: "not a url" }).success,
    ).toBe(false);
  });
});

describe("steps", () => {
  test("a new app promo takes a web address, and no folder in a home", () => {
    for (const ok of [
      "https://github.com/example/app",
      "/srv/repos/app",
      "/Users/Shared/app",
    ])
      expect(appRepoProblem(ok)).toBeNull();
    for (const home of ["/Users/me/app", "/home/me/app", "/root/app", "~/app"])
      expect(appRepoProblem(home)).toContain("cannot read your home folder");
    for (const bad of ["", "../app", "github.com/example/app", "https://"])
      expect(appRepoProblem(bad)).toContain("It starts with https://");
    // Videos from before keep theirs.
    const topic = { type: "app", repo: "/Users/me/app" };
    expect(TopicInput.safeParse(topic).success).toBe(true);
  });

  test("a topic is text, a URL or an app reference (FR-TP-1)", () => {
    expect(
      TopicInput.safeParse({ type: "app", repo: "/srv/repos/my-app" }).success,
    ).toBe(true);
    expect(
      TopicInput.safeParse({
        type: "app",
        repo: "https://github.com/example/app",
      }).success,
    ).toBe(true);
    // A relative path depends on where the worker runs: refused at once.
    expect(
      TopicInput.safeParse({ type: "app", repo: "../my-app" }).success,
    ).toBe(false);
    expect(
      TopicInput.safeParse({ type: "url", url: "ftp://example.com/x" }).success,
    ).toBe(false);
    expect(
      TopicInput.safeParse({ type: "url", url: "https://example.com" }).success,
    ).toBe(true);
    expect(TopicInput.safeParse({ type: "text", text: "" }).success).toBe(
      false,
    );
  });
  test("a research fact needs a source URL (FR-RS-1)", () => {
    const brief = {
      topic: "t",
      angle: "a",
      facts: [{ claim: "c", source: "https://git-scm.com" }],
      avoid: [],
    };
    expect(ResearchBrief.safeParse(brief).success).toBe(true);
    expect(
      ResearchBrief.safeParse({
        ...brief,
        facts: [{ claim: "c", source: "trust me" }],
      }).success,
    ).toBe(false);
  });
  test("a script has 2–3 hooks and the chosen one exists (FR-SC-1)", () => {
    const script = {
      hooks: [
        { text: "a", why: "b" },
        { text: "c", why: "d" },
      ],
      chosenHook: 1,
      rationale: "r",
      sections: [{ kind: "hook", text: "c" }],
    };
    expect(ScriptOutput.safeParse(script).success).toBe(true);
    expect(ScriptOutput.safeParse({ ...script, chosenHook: 2 }).success).toBe(
      false,
    );
    expect(
      ScriptOutput.safeParse({ ...script, hooks: [script.hooks[0]] }).success,
    ).toBe(false);
  });
  test("a publish pack never contains the MP4 and its hashtags are valid (FR-PP-1)", () => {
    const pack = {
      zipAssetId: uuid(4),
      coverAssetId: uuid(5),
      coverTitle: "Three git aliases",
      posts: {
        instagram: null,
        tiktok: { caption: "Comment GIT for the list" },
        youtube_shorts: null,
      },
      hashtags: ["#git", "#dev_tips", "#terminal"],
      ctaKeyword: "GIT",
    };
    expect(PublishPackOutput.safeParse(pack).success).toBe(true);
    expect(
      PublishPackOutput.safeParse({ ...pack, mp4AssetId: uuid(6) }).success,
    ).toBe(false);
    expect(
      PublishPackOutput.safeParse({ ...pack, hashtags: ["git", "#a", "#b"] })
        .success,
    ).toBe(false);
  });
  test("a step row", () => {
    const step = {
      id: uuid(7),
      videoId: uuid(8),
      kind: "script",
      version: 1,
      status: "waiting_owner",
      createdAt: "2026-12-24T10:00:00.000Z",
      input: {},
      output: null,
      comment: null,
      rationale: null,
      stale: false,
      failure: null,
    };
    expect(Step.safeParse(step).success).toBe(true);
    expect(Step.safeParse({ ...step, version: 0 }).success).toBe(false);
    const failure = { reason: "timeout", detail: "the job expired" };
    expect(Step.safeParse({ ...step, failure }).success).toBe(true);
    expect(
      Step.safeParse({ ...step, failure: { ...failure, reason: "crash" } })
        .success,
    ).toBe(false);
  });
  test("gate actions (FR-PL-3)", () => {
    expect(GateAction.safeParse({ action: "approve" }).success).toBe(true);
    expect(
      GateAction.safeParse({ action: "edit", output: { a: 1 } }).success,
    ).toBe(true);
    expect(
      GateAction.safeParse({ action: "reject", reason: null }).success,
    ).toBe(true);
    expect(
      GateAction.safeParse({ action: "regenerate", comment: "shorter hook" })
        .success,
    ).toBe(true);
    // Blank: the open timecoded comments may say it all (FR-PL-9).
    expect(
      GateAction.parse({ action: "regenerate", comment: "   " }),
    ).toMatchObject({ comment: "" });
    expect(GateAction.safeParse({ action: "publish" }).success).toBe(false);
  });
});

describe("worker API (TRD §4.2)", () => {
  test("a claimed job with models this worker does not know keeps the rest", () => {
    const job = {
      id: "j",
      attempt: 1,
      input: {},
      kind: "style",
      styleRunId: uuid(1),
    };
    const agents = structuredClone(DEFAULT_SETTINGS.agents);
    expect(ClaimedJob.parse({ ...job, agents })).toEqual({ ...job, agents });
    Object.assign(agents.script["claude-cli"], { model: "claude-next" });
    expect(ClaimedJob.parse({ ...job, agents })).toEqual(job);
  });
  test("job payload and claimed job", () => {
    expect(
      JobPayload.safeParse({ stepId: uuid(9), stepVersion: 2 }).success,
    ).toBe(true);
    expect(
      ClaimedJob.safeParse({
        id: "j1",
        kind: "voice",
        stepId: uuid(9),
        stepVersion: 2,
        attempt: 1,
        input: {},
      }).success,
    ).toBe(true);
    expect(
      ClaimedJob.safeParse({
        id: "j1",
        kind: "render",
        stepId: uuid(9),
        stepVersion: 2,
        attempt: 1,
        input: {},
      }).success,
    ).toBe(false);
  });
  test("complete lists asset ids", () => {
    expect(
      CompleteRequest.safeParse({ output: {}, assetIds: [uuid(10)] }).success,
    ).toBe(true);
    expect(
      CompleteRequest.safeParse({ output: {}, assetIds: ["x"] }).success,
    ).toBe(false);
  });
  test("a usage-limit failure needs retryAt", () => {
    expect(
      FailRequest.safeParse({ reason: "timeout", detail: "slow" }).success,
    ).toBe(true);
    expect(
      FailRequest.safeParse({ reason: "usage_limit", detail: "limit" }).success,
    ).toBe(false);
    expect(
      FailRequest.safeParse({
        reason: "usage_limit",
        detail: "limit",
        retryAt: "2026-12-22T20:00:00Z",
      }).success,
    ).toBe(true);
  });
  test("asset upload requests are bounded and hashed", () => {
    const req = {
      kind: "voice_take",
      bytes: 1024,
      sha256: "a".repeat(64),
      mime: "audio/wav",
    };
    expect(AssetCreateRequest.safeParse(req).success).toBe(true);
    expect(
      AssetCreateRequest.safeParse({ ...req, sha256: "xyz" }).success,
    ).toBe(false);
    expect(
      AssetCreateRequest.safeParse({ ...req, kind: "secrets" }).success,
    ).toBe(false);
    expect(
      AssetCreateRequest.safeParse({ ...req, bytes: 3 * 1024 ** 3 }).success,
    ).toBe(false);
  });
});

describe("Studio API", () => {
  test("default settings are valid, and there is no switch for every step any more", () => {
    expect(Settings.parse(DEFAULT_SETTINGS)).toEqual(DEFAULT_SETTINGS);
    expect(
      Settings.safeParse({ ...DEFAULT_SETTINGS, globalAuto: false }).success,
    ).toBe(false);
  });
  test("creating a video needs a channel and a topic", () => {
    expect(
      VideoCreate.safeParse({
        channelId: uuid(11),
        title: "Git internals",
        topic: { type: "text", text: "how git stores files" },
      }).success,
    ).toBe(true);
    expect(
      VideoCreate.safeParse({
        channelId: uuid(11),
        title: "",
        topic: { type: "text", text: "abc" },
      }).success,
    ).toBe(false);
  });
});
