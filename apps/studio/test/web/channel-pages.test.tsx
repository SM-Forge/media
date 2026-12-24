// @vitest-environment jsdom
import { Channel, type ChannelInput } from "@media/schema";
import type { FastifyInstance } from "fastify";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "vitest";
import { buildServer } from "../../src/index.js";
import { runMigrations } from "../../src/db/migrate.js";
import { AssetService } from "../../src/storage/assets.js";
import type { ObjectStore } from "../../src/storage/object-store.js";
import { createApi, type StudioApi } from "../../src/web/api.js";
import {
  avatarFromSeed,
  describeLook,
  NEW_CHANNEL,
} from "../../src/web/channel-form.js";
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
let api: StudioApi;
let base: string;

beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  store = await freshStore();
  app = buildServer({
    db: fresh.database.db,
    store,
    assets: new AssetService(fresh.database.db, store),
  });
  base = await app.listen({ port: 0, host: "127.0.0.1" });
  api = createApi(base);
}, 60_000);
afterEach(cleanup);
afterAll(async () => {
  await app?.close();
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
const channelIdIn = (path: string) => path.split("/").at(-1)!;

describe("new channel", () => {
  test("is created from the form, every setting included", async () => {
    await render(api, "/channels");
    await click(link("New channel"));
    await until(() => expect(heading()).toBe("New channel"));
    await type(field("name"), "Rust Bites");
    await type(field("slug"), "rust-bites");
    await type(field<HTMLSelectElement>("language"), "fr");
    await click(field("platform-tiktok"));
    await click(field("platform-youtube_shorts"));
    await type(field("ctaKeyword"), "RUST");
    await type(field("palette-accent"), "#ff5500");
    await type(field("font"), "Space Grotesk");
    await type(field("radius"), "24");
    await type(field<HTMLSelectElement>("captionStyle"), "headline");
    // The English voice made way for one that speaks French.
    expect(field("voice").value).toBe("ff_siwis");
    await type(field<HTMLSelectElement>("agentOrder"), "Codex only");
    await type(field<HTMLSelectElement>("mode-script"), "auto");
    await type(field<HTMLTextAreaElement>("styleMd"), "# STYLE.md\n");
    await type(
      field<HTMLTextAreaElement>("topicSources"),
      '[{"type":"youtube_search","query":"rust"}]',
    );
    await click(button("Create the channel"));
    await until(() => expect(heading()).toBe("Rust Bites"));
    const created = await api.channel(channelIdIn(location()));
    expect(created).toMatchObject({
      slug: "rust-bites",
      language: "fr",
      platforms: ["instagram", "youtube_shorts"],
      ctaKeyword: "RUST",
      styleMd: "# STYLE.md\n",
      voice: { source: "library", engine: "kokoro", voice: "ff_siwis" },
      agentOrder: ["codex-cli"],
      defaultModes: { script: "auto" },
      topicSources: [{ type: "youtube_search", query: "rust" }],
      archivedAt: null,
    });
    expect(created.brandKit).toMatchObject({
      font: "Space Grotesk",
      radius: 24,
      captionStyle: "headline",
      palette: { accent: "#ff5500" },
    });
    expect(field("slug").readOnly).toBe(true);
  });

  test("shows what the Studio rejects, field by field", async () => {
    await render(api, "/channels/new");
    await type(field("name"), "Bad");
    await type(field("slug"), "Bad Slug");
    await type(field("ctaKeyword"), "lower");
    await click(button("Create the channel"));
    await until(() => expect(alert()).toContain("invalid channel"));
    expect(alert()).toContain("ctaKeyword: 2–20 uppercase letters or digits");
    expect(alert()).toMatch(/slug: /);
    expect(location()).toBe("/channels/new");
  });

  test("checks the trend sources before sending", async () => {
    await render(api, "/channels/new");
    await type(field<HTMLTextAreaElement>("topicSources"), "[{oops");
    await click(button("Create the channel"));
    expect(alert()).toBe("Trend sources must be a JSON list of sources.");
  });
});

describe("existing channel", () => {
  test("edits, uploads a logo, and removes it", async () => {
    const c = await api.createChannel(settings("edit-me"));
    await render(api, `/channels/${c.id}`);
    await until(() => expect(heading()).toBe("Channel edit-me"));
    expect(link("Export")?.getAttribute("href")).toBe(
      `${base}/api/channels/${c.id}/export`,
    );
    await type(field("name"), "Edited");
    await type(field<HTMLSelectElement>("mode-voice"), "manual");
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
    await click(button("Save"));
    await until(() => expect(text()).toContain("Saved."));
    const saved = await api.channel(c.id);
    expect(saved.name).toBe("Edited");
    expect(saved.defaultModes).toEqual({ voice: "manual" });
    expect(saved.brandKit.logoAssetId).toEqual(expect.any(String));
    await until(() => expect(heading()).toBe("Edited"));

    await click(button("Remove logo"));
    await type(field<HTMLSelectElement>("mode-voice"), "");
    await click(button("Save"));
    // "Saved." is still on screen from the first save: wait for the data instead.
    await until(async () => {
      const after = await api.channel(c.id);
      expect(after.brandKit.logoAssetId).toBeNull();
      expect(after.defaultModes).toEqual({});
    });
    await until(() => expect(text()).toContain("Saved."));
  });

  test("the avatar: turned on, framed, drawn again, then off (V11-02c)", async () => {
    const c = await api.createChannel(settings("with-face"));
    await render(api, `/channels/${c.id}`);
    await until(() => expect(heading()).toBe("Channel with-face"));
    // The form renders once the channel is loaded.
    await until(() => expect(field("avatar")).toBeTruthy());
    expect(document.querySelector('[name="avatarSeed"]')).toBeNull();
    await click(field("avatar"));
    await until(() => expect(field("avatarSeed").value).toBe("with-face"));
    expect(text()).toContain(
      describeLook(avatarFromSeed("with-face", c.brandKit).look),
    );
    // New looks are drawn rich (V11-02f).
    expect(field<HTMLSelectElement>("avatarStyle").value).toBe("rich");
    await type(field<HTMLSelectElement>("avatarFraming"), "head");
    await type(field<HTMLSelectElement>("avatarPresence"), "always");
    await type(field<HTMLSelectElement>("avatarStyle"), "flat");
    await type(field("avatarSeed"), "presenter");
    await click(button("Save"));
    await until(() => expect(text()).toContain("Saved."));
    await until(async () =>
      expect((await api.channel(c.id)).avatar).toEqual(
        avatarFromSeed("presenter", c.brandKit, "head", "always", "flat"),
      ),
    );

    // The button reads "Saving…" until the answer is in: wait for each one.
    await until(() => expect(button("New look")).toBeTruthy());
    await click(button("New look"));
    await until(() => expect(field("avatarSeed").value).not.toBe("presenter"));
    expect(field<HTMLSelectElement>("avatarFraming").value).toBe("head");
    expect(field<HTMLSelectElement>("avatarPresence").value).toBe("always");
    expect(field<HTMLSelectElement>("avatarStyle").value).toBe("flat");
    await click(field("avatar"));
    await until(() => expect(button("Save")).toBeTruthy());
    await click(button("Save"));
    await until(async () =>
      expect((await api.channel(c.id)).avatar).toBeNull(),
    );
  });

  test("a look stored before the rich style shows as flat, and stays flat when redrawn", async () => {
    const c = await api.createChannel(settings("old-look"));
    const old = avatarFromSeed("old-look", c.brandKit);
    const look = { ...old.look };
    delete look.style;
    await api.updateChannel(
      c.id,
      settings("old-look", { avatar: { ...old, look } }),
    );
    await render(api, `/channels/${c.id}`);
    await until(() => expect(field("avatarStyle")).toBeTruthy());
    expect(field<HTMLSelectElement>("avatarStyle").value).toBe("flat");
    await type(field("avatarSeed"), "again");
    await click(button("Save"));
    await until(async () =>
      expect((await api.channel(c.id)).avatar?.look.style).toBe("flat"),
    );
  });

  test("describeLook names the framing, the hair and the extras", () => {
    const look = avatarFromSeed("x", NEW_CHANNEL.brandKit).look;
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

  test("a cloned voice is shown, not edited", async () => {
    const c = await api.createChannel(settings("clone-voice"));
    const sample = await api.uploadAsset(
      "voice_sample",
      new File([new Uint8Array(64)], "a.wav", { type: "audio/wav" }),
      c.id,
    );
    await api.updateChannel(
      c.id,
      settings("clone-voice", {
        voice: {
          source: "clone",
          engine: "chatterbox",
          sampleAssetIds: [sample],
        },
      }),
    );
    await render(api, `/channels/${c.id}`);
    await until(() =>
      expect(text()).toContain("Cloned voice (chatterbox, 1 samples)"),
    );
    expect(document.querySelector('[name="voice"]')).toBeNull();
  });

  test("the caption styles are offered, and an unknown one is kept (V11-02g)", async () => {
    const c = await api.createChannel(
      settings("old-style", {
        brandKit: { ...NEW_CHANNEL.brandKit, captionStyle: "box" },
      }),
    );
    await render(api, `/channels/${c.id}`);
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

  test("archive, restore, then delete after a confirmation", async () => {
    const c = await api.createChannel(settings("short-lived"));
    await render(api, `/channels/${c.id}`);
    await until(() => expect(button("Archive")).toBeTruthy());
    expect(button("Delete")).toBeUndefined();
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
    await click(button("Delete the channel"));
    await until(() => expect(location()).toBe("/channels"));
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

  test("a delete the Studio refuses is explained", async () => {
    const c = await api.createChannel(settings("has-videos"));
    await api.setArchived(c.id, true);
    await app.inject({ method: "GET", url: "/health" });
    const { video } = await import("../../src/db/schema.js");
    await fresh.database.db.insert(video).values({
      channelId: c.id,
      title: "v",
      topic: { type: "text", text: "git" },
    });
    await render(api, `/channels/${c.id}`);
    await until(() => expect(button("Delete")).toBeTruthy());
    await click(button("Delete"));
    await click(button("Delete the channel"));
    await until(() =>
      expect(alert()).toBe("the channel has videos: keep it archived"),
    );
  });

  test("an unknown channel says so", async () => {
    await render(api, "/channels/00000000-0000-4000-8000-000000000000");
    await until(() => expect(alert()).toMatch(/unknown channel/));
  });
});

describe("channel list", () => {
  test("imports an exported channel and opens it", async () => {
    const c = await api.createChannel(settings("round-trip"));
    const archive = await (await fetch(api.exportUrl(c.id))).arrayBuffer();
    await api.setArchived(c.id, true);
    await api.deleteChannel(c.id);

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
    expect(text()).toContain("in-the-attic (archived)");
    await click(link("Channel in-the-attic"));
    await until(() =>
      expect(heading()).toBe("Channel in-the-attic (archived)"),
    );
    await click(link("Channels"));
    await until(() => expect(location()).toBe("/channels"));
  });
});
