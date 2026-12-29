// @vitest-environment jsdom
import {
  Channel,
  type ChannelDeletionPlan,
  type ChannelInput,
} from "@media/schema";
import { eq } from "drizzle-orm";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { buildServer } from "../../src/index.js";
import { channel, post, video } from "../../src/db/schema.js";
import { runMigrations } from "../../src/db/migrate.js";
import { JobQueue } from "../../src/jobs/queue.js";
import { AssetService } from "../../src/storage/assets.js";
import type { ObjectStore } from "../../src/storage/object-store.js";
import { ApiError, createApi, type StudioApi } from "../../src/web/api.js";
import { PALETTES } from "../../src/web/channel-draft.js";
import {
  avatarFromSeed,
  describeLook,
  NEW_CHANNEL,
} from "../../src/web/channel-form.js";
import { VoiceService } from "../../src/voices/service.js";
import { freshDatabase } from "../helpers/db.js";
import { freshStore } from "../helpers/storage.js";
import {
  alert,
  button,
  choose,
  cleanup,
  click,
  dialog,
  field,
  heading,
  link,
  location,
  press,
  render,
  text,
  type,
  until,
} from "./harness.js";

// V1-11 in the browser: create, edit, archive, delete, export and import a
// channel through the pages, against a real Studio, Postgres and MinIO.

let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let store: ObjectStore;
let app: FastifyInstance;
let queue: JobQueue;
let api: StudioApi;
let base: string;

beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  store = await freshStore();
  // The saved voices need the job queue.
  queue = new JobQueue(fresh.url);
  await queue.start();
  const assets = new AssetService(fresh.database.db, store);
  app = buildServer({
    db: fresh.database.db,
    voices: new VoiceService(fresh.database.db, queue, assets),
    store,
    assets,
  });
  base = await app.listen({ port: 0, host: "127.0.0.1" });
  api = createApi(base);
}, 60_000);
afterEach(cleanup);
afterAll(async () => {
  await app?.close();
  await queue?.stop();
  store?.destroy();
  await fresh?.drop();
});

const settings = (
  slug: string,
  over: Partial<ChannelInput> = {},
): ChannelInput => ({
  ...NEW_CHANNEL,
  slug,
  name: `Channel ${slug}`,
  ctaKeyword: "CODE",
  ...over,
});
const addVideo = (channelId: string, title: string) =>
  fresh.database.db
    .insert(video)
    .values({ channelId, title, topic: { type: "text", text: "git" } });
const channelIdIn = (path: string) => path.split(/[/?]/)[2]!;

/** The buttons of a choice, by its label: `Mode of Script`. */
const option = (group: string, label: string) =>
  [
    ...document.querySelectorAll(
      `[role="group"][aria-label="${group}"] button`,
    ),
  ].find((b) => b.textContent === label);
const answer = (label: string) =>
  [...document.querySelectorAll('[role="alertdialog"] button')].find(
    (b) => b.textContent === label,
  );
const at = () => document.querySelector('[aria-current="step"]')?.textContent;
const next = () => click(button("Continue"));
const wizard = async (path = "/channels/new") => {
  await render(api, path);
  await until(() => expect(dialog()?.textContent).toContain("New channel"));
};
/** A tab of the channel's page: the draft goes along. */
const tab = async (label: string) => {
  await click(
    [...document.querySelectorAll(".tabs a")].find(
      (a) => a.textContent === label,
    ),
  );
};
const saveIt = async () => {
  await click(button("Save"));
  await until(() => expect(button("Save")).toBeUndefined());
};

describe("the wizard (FR-CH-4)", () => {
  test("creates a working channel, step by step", async () => {
    await render(api, "/channels");
    await click(link("New channel"));
    await until(() => expect(at()).toBe("1Basics"));
    expect(location()).toBe("/channels/new");
    expect(document.activeElement).toBe(field("name"));
    await type(field("name"), "Brèves de Rust");
    // The name gives the slug and the keyword, until they are typed.
    expect(field("slug").value).toBe("breves-de-rust");
    expect(field("ctaKeyword").value).toBe("BREVES");
    await type(field("ctaKeyword"), "rust");
    await type(field("name"), "Brèves Rust");
    expect(field("slug").value).toBe("breves-rust");
    expect(field("ctaKeyword").value).toBe("RUST");
    await click(option("Language", "French"));
    await click(field("platform-tiktok"));
    await click(field("platform-youtube_shorts"));
    await next();

    // The reference videos can wait (references.test.tsx).
    expect(at()).toBe("2References");
    expect(text()).toContain("You can skip this");
    await next();

    expect(at()).toBe("3Brand kit");
    await click(option("Start from", "Orange"));
    await type(field("palette-accent"), "#ff5500");
    await next();

    expect(at()).toBe("4Voice and avatar");
    // The English voice made way for one that speaks French.
    await until(() => expect(button("Play Siwis")).toBeTruthy());
    expect(
      document.querySelector('.voice-cards [aria-pressed="true"]')?.textContent,
    ).toContain("Siwis");
    await click(field("avatar"));
    await click(button("New look"));
    await next();

    expect(at()).toBe("5Sources");
    await click(button("Remove Hacker News"));
    await type(field("source-0"), "rust");
    await click(button("Feed"));
    await click(button("Create the channel"));
    expect(text()).toContain("The full address of the feed");
    await type(field("source-1"), "https://example.org/feed.xml");
    await type(
      field<HTMLTextAreaElement>("topicBrief"),
      "Rust, for beginners.",
    );
    await click(button("Create the channel"));
    await until(() => expect(heading()).toBe("Brèves Rust"));
    const created = await api.channel(channelIdIn(location()));
    expect(created).toMatchObject({
      slug: "breves-rust",
      language: "fr",
      platforms: ["instagram", "youtube_shorts"],
      ctaKeyword: "RUST",
      voice: { source: "library", engine: "kokoro", voice: "ff_siwis" },
      brandKit: { palette: { ...PALETTES.Orange, accent: "#ff5500" } },
      defaultModes: {},
      topicSources: [
        { type: "github_trending", language: "rust" },
        { type: "rss", url: "https://example.org/feed.xml" },
      ],
      topicBrief: "Rust, for beginners.",
      archivedAt: null,
    });
    // Drawn in the colours that were chosen.
    expect(created.avatar!.look.shirt).toBe("#ff5500");
    expect(dialog()).toBeNull();

    // It works: a video starts from its message.
    await click(button("New video"));
    await until(() =>
      expect(field<HTMLSelectElement>("channel").value).toBe(created.id),
    );
  });

  test("a step says what to fix before the next one; Back keeps the answers", async () => {
    await api.createChannel(settings("taken-name"));
    await wizard();
    await next();
    expect(at()).toBe("1Basics");
    expect(text()).toContain("Give the channel a name");
    expect(text()).toContain("2 to 20 capital letters or digits");
    await click(field("platform-instagram"));
    await click(field("platform-tiktok"));
    expect(text()).toContain("Choose at least one");
    await click(field("platform-tiktok"));
    await type(field("name"), "Taken name");
    await until(() =>
      expect(text()).toContain("Channel taken-name already uses it"),
    );
    await type(field("slug"), "Bad Slug");
    expect(text()).toContain("A letter first");
    await type(field("slug"), "free-name");
    await next();
    expect(at()).toBe("2References");
    await click(button("Back"));
    expect(field("slug").value).toBe("free-name");
  });

  test("a slug taken meanwhile brings the first step back", async () => {
    await wizard();
    await type(field("name"), "Race");
    await next();
    await next();
    await next();
    await next();
    await api.createChannel(settings("race"));
    await click(button("Create the channel"));
    await until(() =>
      expect(alert()).toBe("a channel with the slug race exists"),
    );
    expect(at()).toBe("1Basics");
    expect(location()).toBe("/channels/new");
  });

  test("a saved voice is offered in its language", async () => {
    const voice = await api.createVoice({
      name: "Bright",
      language: "en",
      voice: { ...NEW_CHANNEL.voice, settings: { clarity: 2 } },
      takeIds: [],
    });
    await wizard();
    await type(field("name"), "Speaks bright");
    await next();
    await next();
    await next();
    await until(() => expect(text()).toContain("Bright v1"));
    await click(
      [...document.querySelectorAll(".choices button")].find((b) =>
        b.textContent.startsWith("Bright"),
      ),
    );
    await next();
    await click(button("Create the channel"));
    await until(() => expect(heading()).toBe("Speaks bright"));
    expect(await api.channel(channelIdIn(location()))).toMatchObject({
      voiceVersionId: voice.versions[0]!.id,
      voice: { settings: { clarity: 2 } },
    });
  });

  test("leaving half-way asks first; untouched, it closes at once", async () => {
    await wizard();
    await press("Escape");
    await until(() => expect(location()).toBe("/channels"));
    expect(dialog()).toBeNull();

    await click(link("New channel"));
    await until(() => expect(at()).toBe("1Basics"));
    await type(field("name"), "Half");
    await press("Escape");
    await until(() =>
      expect(text()).toContain("Leave without creating the channel?"),
    );
    // Escape answers the question, not the wizard behind it.
    await press("Escape");
    await until(() =>
      expect(document.querySelector('[role="alertdialog"]')).toBeNull(),
    );
    expect(field("name").value).toBe("Half");
    expect(location()).toBe("/channels/new");

    await click(button("Close"));
    await until(() => expect(answer("Leave")).toBeTruthy());
    await click(answer("Leave"));
    await until(() => expect(location()).toBe("/channels"));
    expect((await api.channels()).map((c) => c.name)).not.toContain("Half");
  });
});

describe("the page of a channel (FR-CH-1)", () => {
  test("every setting is edited in its tab, and saved as a whole", async () => {
    const c = await api.createChannel(settings("edit-me"));
    await render(api, `/channels/${c.id}`);
    await until(() => expect(heading()).toBe("Channel edit-me"));
    expect(link("Export")?.getAttribute("href")).toBe(
      `${base}/api/channels/${c.id}/export`,
    );
    expect(button("Save")).toBeUndefined();
    expect(field("slug").readOnly).toBe(true);
    await type(field("name"), "Edited");
    await click(option("Language", "French"));
    await click(field("platform-tiktok"));
    await click(field("platform-youtube_shorts"));
    await type(field("ctaKeyword"), "edit");

    await tab("Brand kit");
    expect(location()).toBe(`/channels/${c.id}?tab=brand`);
    // The accent alone counts in a new video (V12-91).
    expect(
      [...document.querySelectorAll("input[type=color]")].map(
        (i) => (i as HTMLInputElement).name,
      ),
    ).toEqual(["palette-accent"]);
    expect(document.querySelectorAll(".brand-stills .brand-still").length).toBe(
      2,
    );
    await type(field("palette-accent"), "#ff5500");
    await type(field("font"), "Space Grotesk");
    await type(field("mono"), "Fira Code");
    await type(field("radius"), "24");
    await type(field<HTMLSelectElement>("captionStyle"), "headline");

    await tab("STYLE.md");
    await type(field<HTMLTextAreaElement>("styleMd"), "# STYLE.md\n");

    await tab("Pipeline");
    await click(option("Mode of Script", "Auto"));
    await click(option("Mode of Voice", "Auto"));
    await click(option("Mode of Voice", "Manual"));
    await type(field<HTMLSelectElement>("agentOrder"), "Codex only");
    await type(field<HTMLSelectElement>("drawingsPerVideo"), "1");

    await tab("Topic sources");
    await click(button("YouTube"));
    await type(field("source-0"), "rust");
    await click(button("GitHub"));
    await click(button("Product Hunt"));
    // One Product Hunt is enough.
    expect(button("Product Hunt")).toBeUndefined();
    await type(field<HTMLTextAreaElement>("topicBrief"), "Rust.");
    expect(text()).toContain(
      "Not saved yet: Basics, Brand kit, Voice, STYLE.md, Pipeline, Topic sources",
    );
    // Nothing is stored before the owner saves.
    expect(await api.channel(c.id)).toEqual(c);

    await press("s", { metaKey: true });
    await until(() => expect(text()).toContain("Saved."));
    await until(() => expect(heading()).toBe("Edited"));
    expect(button("Save")).toBeUndefined();
    expect(await api.channel(c.id)).toEqual({
      ...c,
      name: "Edited",
      language: "fr",
      platforms: ["instagram", "youtube_shorts"],
      ctaKeyword: "EDIT",
      brandKit: {
        ...c.brandKit,
        palette: { ...c.brandKit.palette, accent: "#ff5500" },
        font: "Space Grotesk",
        mono: "Fira Code",
        radius: 24,
        captionStyle: "headline",
      },
      voice: { source: "library", engine: "kokoro", voice: "ff_siwis" },
      styleMd: "# STYLE.md\n",
      defaultModes: { script: "auto" },
      agentOrder: ["codex-cli"],
      drawingsPerVideo: 1,
      topicSources: [
        { type: "youtube_search", query: "rust" },
        { type: "github_trending", language: null },
        { type: "product_hunt" },
      ],
      topicBrief: "Rust.",
    });
  });

  test("a mistake opens its tab and says what to do; Discard forgets it", async () => {
    const c = await api.createChannel(settings("mistaken"));
    await render(api, `/channels/${c.id}?tab=sources`);
    await until(() => expect(button("Feed")).toBeTruthy());
    await click(button("Feed"));
    await tab("Basics");
    await click(button("Save"));
    await until(() => expect(location()).toBe(`/channels/${c.id}?tab=sources`));
    expect(text()).toContain("The full address of the feed");
    expect(text()).toContain("Something needs a fix first");
    await click(button("Discard"));
    expect(text()).toContain("No sources");
    expect(button("Save")).toBeUndefined();
    expect(await api.channel(c.id)).toEqual(c);
  });

  test("what the Studio refuses is shown, and nothing is lost", async () => {
    const c = await api.createChannel(settings("refused"));
    await render(
      {
        ...api,
        updateChannel: () => Promise.reject(new Error("no answer")),
      },
      `/channels/${c.id}`,
    );
    await until(() => expect(heading()).toBe("Channel refused"));
    await type(field("name"), "Kept");
    await click(button("Save"));
    await until(() => expect(alert()).toBe("no answer"));
    expect(field("name").value).toBe("Kept");
  });

  test("leaving with changes asks first; another tab does not", async () => {
    const c = await api.createChannel(settings("leave-me"));
    await render(api, `/channels/${c.id}`);
    await until(() => expect(heading()).toBe("Channel leave-me"));
    await type(field("name"), "Half");
    await tab("Voice");
    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    await click(link("Topics"));
    await until(() => expect(text()).toContain("Leave without saving?"));
    await click(answer("Cancel"));
    expect(location()).toBe(`/channels/${c.id}?tab=voice`);
    await click(link("Topics"));
    await until(() => expect(answer("Leave")).toBeTruthy());
    await click(answer("Leave"));
    await until(() => expect(location()).toBe("/topics"));
  });

  test("a logo is uploaded, and removed", async () => {
    const c = await api.createChannel(settings("with-logo"));
    await render(api, `/channels/${c.id}?tab=brand`);
    await until(() => expect(field("logo")).toBeTruthy());
    await choose(
      field("logo"),
      new File([new Uint8Array([137, 80, 78, 71])], "logo.png", {
        type: "image/png",
      }),
    );
    await until(() =>
      expect(document.querySelector("img.logo")?.getAttribute("src")).toMatch(
        /^http/,
      ),
    );
    await saveIt();
    expect((await api.channel(c.id)).brandKit.logoAssetId).toEqual(
      expect.any(String),
    );
    await click(button("Remove logo"));
    await saveIt();
    expect((await api.channel(c.id)).brandKit.logoAssetId).toBeNull();
  });

  test("its videos are a tab", async () => {
    const c = await api.createChannel(settings("few-videos"));
    await render(api, `/channels/${c.id}?tab=videos`);
    await until(() => expect(button("Make the first one")).toBeTruthy());
    await click(button("Make the first one"));
    expect(field<HTMLSelectElement>("channel").value).toBe(c.id);
    await click(button("Cancel"));
    await cleanup();
    await addVideo(c.id, "Git worktree");
    await render(api, `/channels/${c.id}?tab=videos`);
    await until(() => expect(link("Git worktree")).toBeTruthy());
    expect(link("Open in Videos")!.getAttribute("href")).toBe(
      `/videos?channel=${c.id}`,
    );
  });

  test("the avatar: turned on, off, and on again as the same person; designed in Avatars (V11-02c, V12-09)", async () => {
    const c = await api.createChannel(settings("with-face"));
    await render(api, `/channels/${c.id}?tab=avatar`);
    await until(() => expect(field("avatar")).toBeTruthy());
    expect(link("Design it in Avatars")).toBeUndefined();
    await click(field("avatar"));
    const drawn = avatarFromSeed("with-face", c.brandKit.palette);
    expect(text()).toContain(describeLook(drawn.look));
    expect(text()).toContain("Save the channel to use it");
    await saveIt();
    // New looks are drawn rich (V11-02f).
    expect((await api.channel(c.id)).avatar).toEqual(drawn);
    expect(link("Design it in Avatars")!.getAttribute("href")).toBe(
      `/avatars/${c.id}`,
    );
    await cleanup();

    const designed = {
      ...drawn,
      look: { ...drawn.look, outfit: "blazer" as const },
      presence: "always" as const,
    };
    await api.saveAvatar(c.id, designed);
    await render(api, `/channels/${c.id}?tab=avatar`);
    await until(() =>
      expect(text()).toContain("Version 2 is waiting for your approval"),
    );
    expect(text()).toContain("In some scenes, as the storyboard picks");
    await cleanup();
    await api.approveAvatar(c.id, 2);
    await render(api, `/channels/${c.id}?tab=avatar`);
    await until(() => expect(text()).toContain("for the whole video"));
    await click(field("avatar"));
    await saveIt();
    expect((await api.channel(c.id)).avatar).toBeNull();
    await click(field("avatar"));
    await saveIt();
    expect((await api.channel(c.id)).avatar).toEqual(designed);
    const { versions, inUse } = (await api.avatars()).find(
      (h) => h.channelId === c.id,
    )!;
    expect([versions.length, inUse]).toEqual([2, 2]);
  });

  test("describeLook names the framing, the hair and the extras", () => {
    const look = avatarFromSeed("x", NEW_CHANNEL.brandKit.palette).look;
    expect(
      describeLook({
        ...look,
        framing: "head",
        hairStyle: "bun",
        glasses: true,
        beard: true,
      }),
    ).toBe("Head only, a bun, glasses, a beard");
    expect(
      describeLook({
        ...look,
        framing: "bust",
        hairStyle: "bald",
        glasses: false,
        beard: false,
      }),
    ).toBe("Head and shoulders, no hair");
  });

  test("the voice: its own clone, a saved one, or an AI voice", async () => {
    const c = await api.createChannel(settings("three-voices"));
    const sample = await api.uploadAsset(
      "voice_sample",
      new File([new Uint8Array(64)], "a.wav", { type: "audio/wav" }),
      c.id,
    );
    const clone = {
      source: "clone" as const,
      engine: "chatterbox",
      sampleAssetIds: [sample],
    };
    await api.updateChannel(c.id, settings("three-voices", { voice: clone }));
    const deep = await api.createVoice({
      name: "Deep",
      language: "en",
      voice: { ...NEW_CHANNEL.voice, settings: { warmth: 2 } },
      takeIds: [],
    });
    const now = () => api.channel(c.id);
    const pressed = () =>
      [
        ...document.querySelectorAll(
          ':is(.choices, .voice-cards) [aria-pressed="true"]',
        ),
      ].map((b) => b.querySelector("b")!.textContent);
    const choice = (name: string) =>
      [
        ...document.querySelectorAll(
          ":is(.choices, .voice-cards) [aria-pressed]",
        ),
      ].find((b) => b.querySelector("b")!.textContent === name);

    await render(api, `/channels/${c.id}?tab=voice`);
    await until(() => expect(choice("Deep v1")).toBeTruthy());
    expect(pressed()).toEqual(["This channel's own voice"]);
    await click(choice("Michael"));
    expect(pressed()).toEqual(["Michael"]);
    await click(choice("This channel's own voice"));
    expect(button("Save")).toBeUndefined();
    await click(choice("Deep v1"));
    await saveIt();
    expect(await now()).toMatchObject({
      voiceVersionId: deep.versions[0]!.id,
      voice: { settings: { warmth: 2 } },
    });
    expect(pressed()).toEqual(["Deep v1"]);
    await until(() => expect(link("Tune Deep in Voices")).toBeTruthy());

    // A newer version is used once the owner picks it.
    const { versions } = await api.addVoiceVersion(deep.id, {
      ...NEW_CHANNEL.voice,
      settings: { warmth: 3 },
    });
    await cleanup();
    await render(api, `/channels/${c.id}?tab=voice`);
    await until(() => expect(text()).toContain("v2 is newer"));
    await click(choice("Deep v1"));
    await saveIt();
    expect((await now()).voiceVersionId).toBe(versions[0]!.id);

    await click(choice("Michael"));
    await saveIt();
    expect(await now()).toMatchObject({
      voiceVersionId: null,
      voice: { source: "library", engine: "kokoro", voice: "am_michael" },
    });
  });

  test("the caption styles are offered, and an unknown one is kept (V11-02g)", async () => {
    const c = await api.createChannel(
      settings("old-style", {
        brandKit: { ...NEW_CHANNEL.brandKit, captionStyle: "box" },
      }),
    );
    await render(api, `/channels/${c.id}?tab=brand`);
    await until(() => expect(field("captionStyle")).toBeTruthy());
    const select = field<HTMLSelectElement>("captionStyle");
    expect(select.value).toBe("box");
    expect([...select.options].map((o) => o.value)).toEqual([
      "box",
      "pop",
      "calm",
      "headline",
    ]);
    expect(select.options[0]!.text).toBe("box (shown as Pop)");
  });

  test("archive, restore, then delete after typing the name", async () => {
    const c = await api.createChannel(settings("short-lived"));
    await render(api, `/channels/${c.id}`);
    await until(() => expect(button("Archive")).toBeTruthy());
    await click(button("Archive"));
    await until(() => expect(heading()).toBe("Channel short-lived (archived)"));
    await click(button("Restore"));
    await until(() => expect(heading()).toBe("Channel short-lived"));
    await click(button("Archive"));
    await until(() => expect(button("Delete")).toBeTruthy());

    await click(button("Delete"));
    expect(dialog()?.textContent).toContain("Delete Channel short-lived?");
    await click(button("Cancel"));
    expect(dialog()).toBeNull();
    expect((await api.channel(c.id)).id).toBe(c.id);
    await click(button("Delete"));
    await until(() =>
      expect(dialog()?.textContent).toContain("Export it first"),
    );
    expect(link("Export the channel")?.getAttribute("href")).toBe(
      api.exportUrl(c.id),
    );
    await type(field("confirm-name"), "Channel short");
    expect(button("Delete the channel")?.disabled).toBe(true);
    await type(field("confirm-name"), c.name);
    await click(button("Delete the channel"));
    await until(() => expect(location()).toBe("/channels"));
    await until(() => expect(text()).toContain(`${c.name} is deleted.`));
    await expect(api.channel(c.id)).rejects.toMatchObject({ status: 404 });
  });

  test("an archive can be undone from its message", async () => {
    const c = await api.createChannel(settings("undo-archive"));
    await render(api, `/channels/${c.id}`);
    await until(() => expect(button("Archive")).toBeTruthy());
    await click(button("Archive"));
    await until(() => expect(text()).toContain("Channel archived"));
    await click(button("Undo"));
    await until(() => expect(text()).toContain("Channel restored"));
    await until(() => expect(heading()).toBe("Channel undo-archive"));
    expect((await api.channel(c.id)).archivedAt).toBeNull();
  });

  test("the dialog says what goes, what stays and what is chosen", async () => {
    const c = await api.createChannel(settings("full"));
    const asked: unknown[] = [];
    const voices = [{ id: c.id, name: "My voice" }];
    const plan: ChannelDeletionPlan = {
      videos: 12,
      making: 2,
      planned: 3,
      posted: 4,
      keptFilms: 1,
      references: 5,
      libraryItems: 2,
      files: 90,
      bytes: 6.2e8,
      recordings: 1,
      voices,
    };
    localStorage.setItem(
      "video-views",
      JSON.stringify([{ name: "Its own", filter: { channel: c.id } }]),
    );
    await render(
      {
        ...api,
        channelDeletion: async () => plan,
        deleteChannel: async (id, body) => {
          asked.push([id, body]);
          if (asked.length === 1) throw new Error("the bucket is away");
          throw new ApiError(404, "unknown channel");
        },
      },
      `/channels/${c.id}`,
    );
    await until(() => expect(button("Delete")).toBeTruthy());
    await click(button("Delete"));
    await until(() => expect(dialog()?.textContent).toContain("12 videos"));
    const said = dialog()!.textContent;
    for (const part of [
      "2 of them still being made",
      "3 planned posts",
      "1 film you chose to keep",
      "5 reference videos",
      "1 recording of a voice",
      "90 files, which gives 620 MB back",
      "What you posted stays online on the platforms",
      "A recorded voice cannot be made again",
    ])
      expect(said).toContain(part);
    // Kept unless the owner says so.
    const box = field(`voice-${c.id}`);
    expect(box.checked).toBe(false);
    await type(field("confirm-name"), ` ${c.name} `);
    await click(button("Delete the channel"));
    await until(() => expect(alert()).toBe("the bucket is away"));
    await click(box);
    await click(button("Delete the channel"));
    // The other tab was first: that is what was asked for.
    await until(() => expect(location()).toBe("/channels"));
    expect(asked).toEqual([
      [c.id, { name: ` ${c.name} `, voiceIds: [] }],
      [c.id, { name: ` ${c.name} `, voiceIds: [c.id] }],
    ]);
    expect(localStorage.getItem("video-views")).toBe("[]");
  });

  test("a deletion that stopped is in sight, and goes on", async () => {
    const c = await api.createChannel(settings("half-gone"));
    const at = new Date();
    await fresh.database.db
      .update(channel)
      .set({ archivedAt: at, deletingAt: at })
      .where(eq(channel.id, c.id));
    await render(api, "/channels");
    const card = () =>
      link("Channel half-gone")?.closest("li")?.textContent ?? "";
    await until(() => expect(card()).toContain("Being deleted"));
    await click(link("Channel half-gone"));
    await until(() =>
      expect(text()).toContain("This channel is being deleted."),
    );
    expect(button("Restore")).toBeUndefined();
    await click(button("Go on with the deletion"));
    await until(() =>
      expect(dialog()?.textContent).toContain("What is left to delete"),
    );
    await type(field("confirm-name"), c.name);
    await click(button("Delete the channel"));
    await until(() => expect(location()).toBe("/channels"));
    await expect(api.channel(c.id)).rejects.toMatchObject({ status: 404 });
  });

  test("the pages that name a channel that is gone show all of them", async () => {
    const gone = "00000000-0000-4000-8000-000000000000";
    for (const path of [
      "/videos",
      "/topics",
      "/library",
      "/activity",
      "/calendar",
    ]) {
      await render(api, `${path}?channel=${gone}`);
      await until(() => expect(location()).not.toContain(gone));
      expect(location()).toMatch(new RegExp(`^${path}`));
      await cleanup();
    }
    await render(api, `/avatars/${gone}`);
    await until(() => expect(text()).toContain("There is no such channel."));
  });

  test("an unknown channel says so", async () => {
    await render(api, "/channels/00000000-0000-4000-8000-000000000000");
    await until(() => expect(text()).toContain("There is no such channel."));
    expect(link("All channels")?.getAttribute("href")).toBe("/channels");
  });
});

describe("channel list", () => {
  test("a card shows the channel's videos and where they go", async () => {
    const c = await api.createChannel(settings("on-a-card"));
    await addVideo(c.id, "Shown on the card");
    await render(api, "/channels");
    const card = () => link("Channel on-a-card")?.closest("li")?.textContent;
    await until(() => expect(card()).toContain("1 video"));
    expect(card()).toContain("CODE");
    expect(card()).toContain("on-a-card · English");
    expect(card()).toContain("0 done");
    expect(card()).toContain("Instagram · TikTok");
  });

  test("imports an exported channel and opens it", async () => {
    const c = await api.createChannel(settings("round-trip"));
    const archive = await (await fetch(api.exportUrl(c.id))).arrayBuffer();
    await api.setArchived(c.id, true);
    await api.deleteChannel(c.id, { name: c.name });

    await render(api, "/channels");
    await until(() => expect(field("import")).toBeTruthy());
    await choose(
      field("import"),
      new File([archive], "round-trip.media-channel.tar.gz", {
        type: "application/gzip",
      }),
    );
    await until(() => expect(alert() ?? location()).toBe(`/channels/${c.id}`));
    await until(() => expect(heading()).toBe("Channel round-trip"));
    // Imported channels come back live; c was read before it was archived.
    expect(Channel.parse(await api.channel(c.id))).toEqual(c);
  });

  test("a bad archive is explained", async () => {
    await render(api, "/channels");
    await choose(field("import"), new File(["not gzip"], "x.tar.gz"));
    await until(() =>
      expect(alert()).toContain("not a channel archive: not gzip data"),
    );
  });

  test("archived channels show on request, and open from their name", async () => {
    const c = await api.createChannel(settings("in-the-attic"));
    await api.setArchived(c.id, true);
    await render(api, "/channels");
    await until(() => expect(link("Channel round-trip")).toBeTruthy());
    expect(link("Channel in-the-attic")).toBeUndefined();
    await click(field("archived"));
    await until(() => expect(link("Channel in-the-attic")).toBeTruthy());
    expect(location()).toBe("/channels?archived=true");
    expect(text()).toContain("Channel in-the-atticArchived");
    await click(link("Channel in-the-attic"));
    await until(() =>
      expect(heading()).toBe("Channel in-the-attic (archived)"),
    );
    await click(link("Channels"));
    await until(() => expect(location()).toBe("/channels"));
  });
});

describe("taking a platform off the list (FR-PO-12)", () => {
  /** Two videos planned on Instagram, one on YouTube that is being published now. */
  async function planned(slug: string) {
    const made = await api.createChannel(
      settings(slug, { platforms: ["instagram", "youtube_shorts"] }),
    );
    const rows = await fresh.database.db
      .insert(video)
      .values(
        ["One", "Two"].map((title) => ({
          channelId: made.id,
          title,
          status: "done" as const,
          topic: { type: "text" as const, text: "git" },
        })),
      )
      .returning();
    const [one, two] = rows.map((v) => v.id) as [string, string];
    const at = (h: number) => new Date(Date.now() + h * 3_600_000);
    const its = { channelId: made.id, state: "planned" as const };
    await fresh.database.db.insert(post).values([
      { ...its, videoId: one, platform: "instagram", plannedAt: at(5) },
      { ...its, videoId: two, platform: "instagram", plannedAt: at(6) },
      {
        ...its,
        videoId: one,
        platform: "youtube_shorts",
        plannedAt: at(5),
        state: "sending",
        doing: "publish",
      },
    ]);
    return { id: made.id, one };
  }
  const listed = async (id: string) => (await api.channel(id)).platforms;
  const question = () =>
    document.querySelector('[role="alertdialog"]')?.textContent;

  test("says what is stopped and asks once; a no saves nothing", async () => {
    const { id } = await planned("off-ask");
    await render(api, `/channels/${id}`);
    await until(() => expect(field("platform-instagram")).toBeTruthy());
    await click(field("platform-instagram"));
    await click(field("platform-tiktok"));
    await click(button("Save"));
    await until(() =>
      expect(question()).toContain("2 planned posts on Instagram are stopped."),
    );
    expect(question()).not.toContain("on YouTube");
    await click(answer("Cancel"));
    expect(await listed(id)).toEqual(["instagram", "youtube_shorts"]);
    expect(button("Save")).toBeTruthy();
    await click(button("Save"));
    await until(() => expect(question()).toBeTruthy());
    await click(answer("Save and stop them"));
    await until(() => expect(text()).toContain("2 posts are stopped"));
    expect(text()).toContain("One, Instagram: stopped.");
    expect(await listed(id)).toEqual(["youtube_shorts", "tiktok"]);
    // It stays until it is read.
    await click(button("OK"));
    expect(text()).not.toContain("2 posts are stopped");
  });

  test("one that is being sent is named, with the way to what became of it", async () => {
    const { id, one } = await planned("off-sending");
    await render(api, `/channels/${id}`);
    await until(() => expect(field("platform-youtube_shorts")).toBeTruthy());
    await click(field("platform-youtube_shorts"));
    await click(button("Save"));
    await until(() =>
      expect(question()).toContain(
        "1 planned post on YouTube Shorts is stopped.",
      ),
    );
    await click(answer("Save and stop it"));
    await until(() =>
      expect(text()).toContain("was being sent at that moment"),
    );
    expect(link("One, YouTube Shorts")?.getAttribute("href")).toBe(
      `/posts/${one}/youtube_shorts`,
    );
    await click(link("One, YouTube Shorts"));
    await until(() =>
      expect(text()).toContain("This channel does not post on YouTube Shorts"),
    );
    expect(text()).toContain(
      "Stopped: the channel does not post on YouTube Shorts any more",
    );
    expect(button("Let it go out after all")).toBeUndefined();
  });

  test("another window took it off: a save of something else leaves it off", async () => {
    const { id } = await planned("off-elsewhere");
    await render(api, `/channels/${id}`);
    await until(() => expect(field("platform-instagram")).toBeTruthy());
    // The other window, or the phone.
    const now = await api.channel(id);
    await api.updateChannel(id, {
      ...settings("off-elsewhere"),
      voice: now.voice,
      platforms: ["youtube_shorts"],
      platformChange: { add: [], off: ["instagram"] },
    });
    expect(field<HTMLInputElement>("platform-instagram").checked).toBe(true);
    await type(field("name"), "Another name");
    await click(field("platform-tiktok"));
    await saveIt();
    expect(await api.channel(id)).toMatchObject({
      name: "Another name",
      platforms: ["youtube_shorts", "tiktok"],
    });
    expect(field<HTMLInputElement>("platform-instagram").checked).toBe(false);
  });

  test("without open posts there is no question", async () => {
    const { id } = await api.createChannel(settings("off-quiet"));
    await render(api, `/channels/${id}`);
    await until(() => expect(field("platform-tiktok")).toBeTruthy());
    await click(field("platform-tiktok"));
    await saveIt();
    expect(await listed(id)).toEqual(["instagram"]);
    expect(text()).not.toContain("stopped");
  });
});
