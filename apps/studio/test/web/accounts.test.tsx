// @vitest-environment jsdom
import { randomBytes } from "node:crypto";
import type {
  AccountAction,
  ChannelAccounts,
  SignInAttempt,
} from "@media/schema";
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
import { connectAccounts } from "../helpers/sign-in.js";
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
  expect(button("Connect — TikTok")?.disabled).toBe(false);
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
  // A phone puts what a page is for below its name (#505): each is a part of its own.
  const [page] = document.querySelectorAll(".account-dialog label:has(> b)");
  expect(page?.querySelector(":scope > b ~ span")?.textContent).toMatch(
    /^(Instagram|Facebook)( and Facebook)?$/,
  );
  await click(document.querySelectorAll('[name="profile"]')[1]);
  await hit("Use this one");
  await until(() => expect(text()).toContain("Instagram is missing"));
  await hit("Try again");
  await hit("Allow");
  await hit("Use this one");
  await until(() => expect(text()).toContain("Instagram connected."));
  // Fault 47: one part, so that the icon never stands on a line without its name.
  expect(document.querySelector(".platform-name svg")).not.toBeNull();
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

test("TikTok has its own simulated sign-in (FR-PO-1)", async () => {
  canvas();
  await open("short-clips");
  await hit("Connect — TikTok");
  expect(text()).toContain("Choose a simulated TikTok account.");
  await hit("Go to sign-in");
  await hit("Allow");
  await hit("Use this one");
  await until(() => expect(text()).toContain("TikTok connected."));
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
    await connectAccounts(api, id, { platform });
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

test("an account whose platform is not on the list says that it gets nothing, and adds it (FR-PO-12)", async () => {
  canvas();
  // Its list: Instagram and TikTok.
  const id = await open("off-list");
  const listed = async () => (await api.channel(id)).platforms;
  await hit("Connect — Instagram");
  await hit("Go to sign-in");
  await hit("Allow");
  await waitFor("Use this one");
  // Only of the one that is not on it, and nothing is ticked for the owner.
  expect(document.querySelector('[name="add-instagram"]')).toBeNull();
  const add = field<HTMLInputElement>("add-facebook");
  expect(add.checked).toBe(false);
  expect(dialog()?.textContent).toContain("Post there too?");
  await hit("Use this one");
  await until(() => expect(text()).toContain("Facebook connected."));
  await press("Escape");
  expect(await listed()).toEqual(["instagram", "tiktok"]);
  await until(() => expect(text()).toContain("Nothing is posted here."));
  expect(button("Add Instagram to the list")).toBeUndefined();
  await hit("Add Facebook to the list");
  await until(() => expect(text()).not.toContain("Nothing is posted here."));
  expect(await listed()).toEqual(["instagram", "tiktok", "facebook"]);

  await hit("Connect — YouTube Shorts");
  await hit("Go to sign-in");
  await hit("Allow");
  await waitFor("Use this one");
  await click(field("add-youtube_shorts"));
  await hit("Use this one");
  await until(() => expect(text()).toContain("YouTube Shorts connected."));
  expect(await listed()).toContain("youtube_shorts");
  await until(() => expect(text()).not.toContain("Nothing is posted here."));
});

test("a platform added here stays on the list when what was changed before is saved (FR-PO-12)", async () => {
  canvas();
  const id = await open("off-and-on");
  await hit("Connect — Instagram");
  await hit("Go to sign-in");
  await hit("Allow");
  await waitFor("Use this one");
  await hit("Use this one");
  await until(() => expect(text()).toContain("Facebook connected."));
  await press("Escape");
  const tab = async (label: string) =>
    click(
      [...document.querySelectorAll(".tabs a")].find(
        (a) => a.textContent === label,
      ),
    );
  await tab("Basics");
  await click(field("platform-tiktok"));
  await tab("Accounts");
  await hit("Add Facebook to the list");
  await until(() => expect(text()).not.toContain("Nothing is posted here."));
  await tab("Basics");
  await until(() =>
    expect(field<HTMLInputElement>("platform-facebook").checked).toBe(true),
  );
  expect(field<HTMLInputElement>("platform-tiktok").checked).toBe(false);
  await hit("Save");
  await until(async () =>
    expect((await api.channel(id)).platforms).toEqual([
      "instagram",
      "facebook",
    ]),
  );
});

/** The routes of a Studio with real platforms, as far as this page needs them. */
const real = (more: Partial<ChannelAccounts> = {}): ChannelAccounts => ({
  available: true,
  kind: "real",
  on: ["instagram", "facebook"],
  aiLabel: true,
  platforms: ["instagram", "facebook"],
  accounts: [],
  ...more,
});
const attempt = (more: Partial<SignInAttempt>): SignInAttempt => ({
  id: "7c1f3a52-0f0e-4f43-9d5a-3f8f3b8f2a11",
  state: "waiting",
  url: "https://www.facebook.com/v27.0/dialog/oauth?state=made-up",
  backHere: true,
  options: [],
  without: [],
  ...more,
});
const page = (name: string, picture: string | null) => ({
  name,
  profiles: [{ platform: "instagram" as const, name, picture }],
  missing: { facebook: "not_allowed" as const },
});

test("a real sign-in happens in the company's window, and the page goes on by itself", async () => {
  const { id } = await api.createChannel({
    ...NEW_CHANNEL,
    name: "Harbour",
    slug: "harbour",
    ctaKeyword: "SEA",
  });
  let now = attempt({});
  const sent: AccountAction[] = [];
  await render(
    {
      ...api,
      accounts: async () => real(),
      signIn: async () => attempt({}),
      signInNow: async () => now,
      changeAccounts: async (_, input) => {
        sent.push(input);
        return real();
      },
    },
    `/channels/${id}?tab=accounts`,
  );
  await waitFor("Connect — Instagram");
  expect(text()).toContain("for everybody to see");
  expect(button("Connect — TikTok")).toBeUndefined();
  expect(text()).toContain("Not set up yet: YouTube Shorts.");
  expect(text()).toContain("Post by hand");
  expect(button("Connect — YouTube Shorts")?.disabled).toBe(true);
  const start = async () => {
    await hit("Continue");
    await until(() =>
      expect(document.querySelector(".account-dialog a")).toBeTruthy(),
    );
  };
  await hit("Connect — Instagram");
  await hit("Go to sign-in");
  await start();
  const link = document.querySelector<HTMLAnchorElement>(".account-dialog a")!;
  expect(link.href).toContain("facebook.com");
  expect(link.rel).toBe("noreferrer");
  expect(text()).toContain("Waiting for you");
  expect(text()).not.toContain("on the computer the Studio runs on");
  now = attempt({ state: "cancelled", url: null });
  await until(() => expect(text()).toContain("Nothing was connected"));
  now = attempt({ state: "failed", url: null });
  await hit("Try again");
  await hit("Continue");
  await until(() => expect(text()).toContain("Facebook gave no access"));
  now = attempt({
    state: "ready",
    url: null,
    without: [{ name: "Page 9", missing: { instagram: "not_allowed" } }],
  });
  await hit("Try again");
  await hit("Continue");
  await until(() => expect(text()).toContain("Page 9 cannot be used"));
  expect(text()).toContain("Allow access and try again");
  now = attempt({ state: "ready", url: null });
  await hit("Try again");
  await hit("Continue");
  await until(() => expect(text()).toContain("No Facebook Page came back"));
  // Three Pages. The picture of the last cannot be read: it connects all the same.
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new TypeError("blocked");
    }),
  );
  now = attempt({
    state: "ready",
    url: null,
    options: [
      page("One", null),
      page("Two", null),
      page("Three", "https://pictures.example/3.jpg"),
    ],
  });
  await hit("Try again");
  await hit("Continue");
  await waitFor("Use this one");
  await click(document.querySelectorAll('[name="profile"]')[2]);
  await hit("Use this one");
  await until(() =>
    expect(text()).toContain("The profile picture could not be copied"),
  );
  expect(sent).toEqual([
    {
      action: "connect",
      signIn: attempt({}).id,
      choice: 2,
      pictures: {},
    },
  ]);
});

test("Meta refuses the account: a role of one's own on the Page is what it can take", async () => {
  const { id } = await api.createChannel({
    ...NEW_CHANNEL,
    name: "Harbour two",
    slug: "harbour-two",
    ctaKeyword: "PORT",
  });
  await connectAccounts(api, id, { platform: "instagram" });
  await db()
    .update(account)
    .set({ state: "refused" })
    .where(eq(account.channelId, id));
  await render(api, `/channels/${id}?tab=accounts`);
  await until(() =>
    expect(text()).toContain("Instagram does not let the Studio post here"),
  );
  expect(text()).toContain("a role of your own on the Facebook Page");
  expect(text()).toContain("from a Business portfolio is not enough");
});

test("a lost account: what stays there is named with its hour and its place, before the owner says anyway (FR-UI-12)", async () => {
  const { id } = await api.createChannel({
    ...NEW_CHANNEL,
    name: "Island",
    slug: "island",
    ctaKeyword: "ISLE",
  });
  const sent: AccountAction[] = [];
  const left = (
    n: number,
    title: string,
    what: "goes_out" | "unsure" | "hidden",
  ) => ({
    videoId: `7c1f3a52-0f0e-4f43-9d5a-3f8f3b8f2a1${n}`,
    title,
    plannedAt: "2027-01-06T17:00:00.000Z",
    what,
    link:
      what === "goes_out" ? "https://studio.youtube.com/video/x/edit" : null,
  });
  const lost: ChannelAccounts["accounts"][number] = {
    platform: "youtube_shorts",
    name: "Films",
    state: "sign_in",
    endsAt: null,
    checkedAt: "2027-01-01T00:00:00.000Z",
    connectedAt: "2027-01-01T00:00:00.000Z",
    pictureAssetId: null,
    planned: 2,
    left: [
      left(1, "Goes out", "goes_out"),
      left(2, "May be out", "unsure"),
      left(3, "Hidden one", "hidden"),
    ],
  };
  let accounts: (typeof lost)[] = [{ ...lost, state: "connected" }];
  await render(
    {
      ...api,
      accounts: async () => real({ on: ["youtube_shorts"], accounts }),
      changeAccounts: async (_, input) => {
        sent.push(input);
        if (sent.length === 1)
          throw new Error("Could not take the video back.");
        accounts = [];
        return real();
      },
    },
    `/channels/${id}?tab=accounts`,
  );
  await hit("Disconnect YouTube Shorts");
  const list = () =>
    document.querySelector(".account-stays")?.textContent ?? "";
  // While the account is good, it is taken back, and nothing is said of it.
  expect(list()).toBe("");
  await click(document.querySelector(".account-dialog .danger-solid"));
  await until(() => expect(text()).toContain("Could not take the video back"));
  expect(sent[0]).not.toHaveProperty("anyway");
  expect(list()).toContain("Goes out: goes online by itself on");
  expect(list()).toContain("May be out: may be online already");
  expect(list()).toContain("Hidden one: is hidden there");
  expect(
    document.querySelector<HTMLAnchorElement>(".account-stays a")!.href,
  ).toBe("https://studio.youtube.com/video/x/edit");
  // What comes after it, as the Studio does it.
  expect(list()).toContain("sends no second one before you say");
  expect(list()).toContain("ten minutes after its hour");
  await hit("Disconnect anyway");
  await until(() => expect(sent).toHaveLength(2));
  expect(sent[1]).toEqual({
    action: "disconnect",
    platform: "youtube_shorts",
    planned: 2,
    keep: true,
    anyway: lost.left.map((l) => l.videoId),
  });
});

test("FR-UI-12: phone connects TikTok by key or saved row and names channels left unchanged", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query === PHONE,
    addEventListener() {},
    removeEventListener() {},
  }));
  const { id } = await api.createChannel({
    ...NEW_CHANNEL,
    name: "Garden",
    slug: "garden-buffer",
    ctaKeyword: "GROW",
  });
  const list = real({
    on: ["tiktok"],
    bufferKeys: [{ accountId: id, channel: "Rain" }],
  });
  const bufferSignIn = vi.fn(async () =>
    attempt({
      state: "ready",
      url: null,
      options: [
        {
          name: "Leaf",
          profiles: [{ platform: "tiktok", name: "Leaf", picture: null }],
          missing: {},
        },
      ],
    }),
  );
  await render(
    {
      ...api,
      accounts: async () => list,
      bufferSignIn,
      changeAccounts: async () => ({ ...list, unchanged: ["Snow"] }),
    },
    `/channels/${id}?tab=accounts`,
  );
  await hit("Connect — TikTok");
  const input = document.querySelector<HTMLInputElement>(".buffer-key input")!;
  expect(input.type).toBe("password");
  expect(input.autocomplete).toBe("off");
  await type(input, "  pretend  ");
  await hit("Check key");
  expect(input.value).toBe("");
  expect(bufferSignIn).toHaveBeenCalledWith({ key: "pretend" });
  await click(document.querySelector(".account-dialog .modal-foot button"));
  await hit("Use the key of Rain");
  expect(bufferSignIn).toHaveBeenLastCalledWith({ accountId: id });
  await hit("Use this one");
  await until(() => expect(text()).toContain("Snow kept its old key"));
});

test("FR-PO-1: reconnect a lost TikTok account in Buffer, replace a revoked key in the Studio", async () => {
  const { id } = await api.createChannel({
    ...NEW_CHANNEL,
    name: "Fern",
    slug: "fern-buffer",
    ctaKeyword: "GROW",
  });
  const list = (state: "refused" | "sign_in") =>
    real({
      on: ["tiktok"],
      accounts: [
        {
          name: "Fern",
          platform: "tiktok",
          state,
          endsAt: null,
          checkedAt: new Date().toISOString(),
          connectedAt: new Date().toISOString(),
          pictureAssetId: null,
          planned: 0,
          left: [],
        },
      ],
    });
  await render(
    {
      ...api,
      accounts: async () => list("refused"),
      changeAccounts: async () => list("sign_in"),
    },
    `/channels/${id}?tab=accounts`,
  );
  await waitFor("Check again — TikTok");
  expect(text()).toContain("Reconnect TikTok in Buffer");
  await hit("Replace the key — TikTok");
  expect(document.querySelector(".buffer-key input")).toBeTruthy();
  await hit("Cancel");
  await hit("Check again — TikTok");
  await waitFor("Replace the key — TikTok");
  expect(text()).toContain("Paste a new key");
  await hit("Disconnect TikTok");
  expect(dialog()?.textContent).toContain("revoke the key");
});

test("the TikTok card and the AI label in each state: off, no account, connected, lost (FR-PO-1, FR-PO-9)", async () => {
  const { id } = await api.createChannel({
    ...NEW_CHANNEL,
    name: "Moss",
    slug: "moss-tiktok",
    ctaKeyword: "MOSS",
  });
  const show = async (more: Partial<ChannelAccounts>) => {
    await cleanup();
    await render(
      {
        ...api,
        accounts: async () => real({ platforms: ["tiktok"], ...more }),
      },
      `/channels/${id}?tab=accounts`,
    );
    await until(() => expect(text()).toContain("Say that it is made with AI"));
  };
  const card = () => document.querySelector('.card[aria-label="TikTok"]');
  const on: ChannelAccounts["on"] = ["instagram", "facebook", "tiktok"];
  const its = (state: "connected" | "sign_in" | "refused") => ({
    on,
    accounts: [
      {
        name: "Moss",
        platform: "tiktok" as const,
        state,
        endsAt: null,
        checkedAt: new Date().toISOString(),
        connectedAt: new Date().toISOString(),
        pictureAssetId: null,
        planned: 2,
        left: [],
      },
    ],
  });

  // Switched off: by hand, and nothing is promised.
  await show({});
  expect(card()).toBeNull();
  expect(text()).toContain("Post by hand");
  expect(text()).toContain("On TikTok you say it yourself.");

  await show({ on });
  expect(card()!.textContent).toContain("Not connected");
  expect(card()!.textContent).toContain(
    "Until it is connected you post there yourself.",
  );
  expect(text()).toContain(
    "you say it yourself until an account is connected.",
  );

  await show(its("connected"));
  expect(card()!.querySelector(".status")!.textContent).toBe("Connected");
  expect(card()!.textContent).toContain("2 planned here.");
  expect(text()).toContain("On Instagram, Facebook, YouTube and TikTok, with");
  expect(text()).not.toContain("yourself");

  await show(its("sign_in"));
  expect(card()!.querySelector(".status")!.textContent).toBe("New key needed");
  expect(card()!.textContent).toContain("so posts wait. Paste a new key.");
  await show(its("refused"));
  expect(card()!.textContent).toContain("Buffer cannot reach this account");
});
