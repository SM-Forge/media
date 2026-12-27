// @vitest-environment jsdom
import { randomBytes } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, expect, test, vi } from "vitest";
import { buildServer } from "../../src/api/server.js";
import { runMigrations } from "../../src/db/migrate.js";
import { account, post, video } from "../../src/db/schema.js";
import { Connections } from "../../src/posting/connections.js";
import { simulatedPlatforms } from "../../src/posting/simulated.js";
import { Vault } from "../../src/posting/vault.js";
import { AssetService } from "../../src/storage/assets.js";
import { createApi } from "../../src/web/api.js";
import { NEW_CHANNEL } from "../../src/web/channel-form.js";
import { PHONE } from "../../src/web/phone.js";
import { freshDatabase } from "../helpers/db.js";
import { freshStore } from "../helpers/storage.js";
import {
  button,
  choose,
  cleanup,
  click,
  dialog,
  field,
  heading,
  press,
  render,
  text,
  type,
  until,
} from "./harness.js";

// FR-PO-1, FR-UI-12: real routes, only the browser's canvas is a stand-in.
let fresh: Awaited<ReturnType<typeof freshDatabase>>;
let app: ReturnType<typeof buildServer>;
let api: ReturnType<typeof createApi>;
const db = () => fresh.database.db;
beforeAll(async () => {
  fresh = await freshDatabase();
  await runMigrations(fresh.database);
  const assets = new AssetService(db(), await freshStore());
  const connections = new Connections(
    db(),
    new Vault(`1:${randomBytes(32).toString("base64")}`),
    simulatedPlatforms(Date.now),
    assets,
  );
  app = buildServer({ db: db(), connections, assets });
  api = createApi(await app.listen({ port: 0 }));
});
afterAll(async () => {
  await app.close();
  await fresh.drop();
});
afterEach(async () => {
  await cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const waitFor = async (label: string) =>
  until(() => expect(button(label)).toBeTruthy());
const hit = async (label: string) => {
  await waitFor(label);
  await click(button(label));
};
const open = async (slug: string) => {
  const { id } = await api.createChannel({
    ...NEW_CHANNEL,
    name: "Northern Lights",
    slug,
    ctaKeyword: "NORTH",
  });
  await render(api, `/channels/${id}?tab=accounts`);
  await waitFor("Connect — Instagram");
  return id;
};
const canvas = () => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    beginPath() {},
    arc() {},
    fill() {},
    fillRect() {},
    moveTo() {},
    lineTo() {},
  } as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(
    (callback) => callback(new Blob(["picture"], { type: "image/png" })),
  );
};

test("cancel, try again, partial Meta access, both accounts, picture choice and disconnect", async () => {
  canvas();
  const id = await open("sign-in");
  expect(button("Connect — TikTok")).toBeUndefined();
  await hit("Connect — Instagram");
  await hit("Go to sign-in");
  await hit("Cancel sign-in");
  expect(text()).toContain("Nothing was connected");
  await hit("Try again");
  await click(document.querySelector(".account-dialog input"));
  await hit("Allow");
  await hit("Use this one");
  await until(() => expect(text()).toContain("Facebook is missing"));
  await hit("Try again");
  await click(document.querySelector(".account-dialog input"));
  await hit("Allow");
  await hit("Back");
  await hit("Allow");
  await waitFor("Use this one");
  await click(document.querySelectorAll('[name="profile"]')[1]);
  await hit("Use this one");
  await until(() => expect(text()).toContain("Instagram is missing"));
  await hit("Try again");
  await hit("Allow");
  await hit("Use this one");
  await until(() => expect(text()).toContain("Instagram connected."));
  await press("Escape");
  await hit("Use Facebook");
  await until(async () =>
    expect((await api.channel(id)).pictureAssetId).toBe(
      (await api.accounts(id)).accounts.find((a) => a.platform === "facebook")
        ?.pictureAssetId,
    ),
  );
  await until(() => expect(button("Use letters")?.disabled).toBe(false));
  await hit("Use letters");
  await until(() =>
    expect(document.querySelector(".channel-mark")?.textContent).toBe("N"),
  );
  await choose(
    field("channelPicture"),
    new File(["custom"], "own.png", { type: "image/png" }),
  );
  await until(() =>
    expect(document.querySelector(".channel-mark img")).toBeTruthy(),
  );
  await hit("Disconnect Instagram");
  await hit("Keep it");
  await hit("Disconnect Instagram");
  await click(document.querySelector(".account-dialog .danger-solid"));
  await waitFor("Connect — Instagram");
  expect(document.querySelector(".channel-mark img")).toBeTruthy();
});

test("phone wizard can finish with YouTube, with no second channel created", async () => {
  canvas();
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === PHONE,
    addEventListener() {},
    removeEventListener() {},
  }));
  await render(api, "/channels/new");
  await until(() => expect(dialog()).toBeTruthy());
  await type(field("name"), "Blue Hour");
  for (let i = 0; i < 4; i++) await hit("Continue");
  await click(field("connectAccounts"));
  await hit("Create the channel");
  await hit("Connect — YouTube Shorts");
  await hit("Go to sign-in");
  await hit("Allow");
  await hit("Use this one");
  await until(() => expect(text()).toContain("YouTube Shorts connected."));
  await hit("Close");
  await hit("Finish");
  await until(() => expect(heading()).toBe("Blue Hour"));
  expect(
    (await api.channels()).filter((c) => c.name === "Blue Hour"),
  ).toHaveLength(1);
});

test("account problems have a way back and the disconnection explains the calendar", async () => {
  const { id } = await api.createChannel({
    ...NEW_CHANNEL,
    name: "Sunrise",
    slug: "sunrise",
    ctaKeyword: "DAWN",
  });
  for (const platform of ["youtube_shorts", "facebook"] as const)
    await api.changeAccounts(id, {
      action: "connect",
      platform,
      choice: 0,
      instagramOnly: false,
      pictures: {},
    });
  await db()
    .update(account)
    .set({ state: "refused" })
    .where(eq(account.platform, "youtube_shorts"));
  await db()
    .update(account)
    .set({ state: "sign_in" })
    .where(eq(account.platform, "facebook"));
  await db()
    .update(account)
    .set({ endsAt: new Date() })
    .where(eq(account.platform, "instagram"));
  const [v] = await db()
    .insert(video)
    .values({
      channelId: id,
      title: "Dawn",
      topic: { type: "text", text: "Dawn" },
      status: "done",
    })
    .returning();
  await db().insert(post).values({
    videoId: v!.id,
    platform: "instagram",
    state: "planned",
    plannedAt: new Date(),
  });
  await render(api, `/channels/${id}?tab=accounts`);
  await hit("Check again");
  await until(() => expect(button("Check again")).toBeUndefined());
  await hit("Sign in again");
  await hit("Cancel");
  await hit("Renew access");
  await press("Escape");
  await hit("Disconnect Instagram");
  expect(text()).toContain("post by hand");
  await click(document.querySelectorAll('[name="keep"]')[1]);
  await click(document.querySelector(".account-dialog .danger-solid"));
  await waitFor("Connect — Instagram");
  expect(await db().select().from(post)).toHaveLength(0);
});

test("without a key Accounts explains the disabled buttons and the channel remains editable", async () => {
  const off = buildServer({ db: db() });
  try {
    const client = createApi(await off.listen({ port: 0 }));
    const { id } = await client.createChannel({
      ...NEW_CHANNEL,
      name: "Garden",
      slug: "garden",
      ctaKeyword: "GREEN",
    });
    await render(client, `/channels/${id}?tab=accounts`);
    await waitFor("Connect — Facebook");
    expect(button("Connect — Facebook")?.disabled).toBe(true);
    expect(text()).toContain("Accounts can’t be connected yet");
    await click(document.querySelector(".tabs a"));
    await until(() => expect(field("name").value).toBe("Garden"));
  } finally {
    await off.close();
  }
});

test("the AI label of the channel is on until the owner switches it off (FR-PO-9)", async () => {
  const id = await open("ai-label");
  const label = () => button("Say that it is made with AI");
  await waitFor("Say that it is made with AI");
  expect(label()?.getAttribute("aria-checked")).toBe("true");
  await click(label());
  await until(() =>
    expect(label()?.getAttribute("aria-checked")).toBe("false"),
  );
  expect((await api.accounts(id)).aiLabel).toBe(false);
});
