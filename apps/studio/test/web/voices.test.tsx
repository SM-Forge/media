// @vitest-environment jsdom
import { type ChannelInput, type VoiceConfig } from "@media/schema";
import { eq } from "drizzle-orm";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { act } from "react";
import { voiceTake } from "../../src/db/schema.js";
import type { StudioApi } from "../../src/web/api.js";
import { NEW_CHANNEL } from "../../src/web/channel-form.js";
import { wav } from "../../src/web/recording.js";
import { startLab } from "../helpers/lab.js";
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
  windowOf,
} from "./harness.js";

// V12-07b in the browser: the owner clones their voice or picks an AI voice,
// tunes it, saves it and uses it (FR-VO-6 to FR-VO-8), against a real Studio,
// database, queue and object store. The test plays the worker and the sound.

const HEART: VoiceConfig = {
  source: "library",
  engine: "kokoro",
  voice: "af_heart",
};

let lab: Awaited<ReturnType<typeof startLab>>;
let api: StudioApi;

beforeAll(async () => {
  lab = await startLab();
  api = lab.api;
}, 60_000);
afterAll(() => lab?.stop());

/** What played, in order. */
let played: string[] = [];
beforeEach(() => {
  played = [];
  localStorage.clear();
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(
    async function (this: HTMLMediaElement) {
      played.push(this.src);
    },
  );
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockReturnValue(undefined);
  // jsdom decodes no sound: this one reads the WAV files `wav` writes.
  vi.stubGlobal(
    "OfflineAudioContext",
    class {
      async decodeAudioData(bytes: ArrayBuffer) {
        const view = new DataView(bytes);
        const data = Float32Array.from(
          { length: (view.byteLength - 44) / 2 },
          (_, i) => view.getInt16(44 + i * 2, true) / 0x7fff,
        );
        return { numberOfChannels: 1, getChannelData: () => data };
      }
    },
  );
});
afterEach(async () => {
  await cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const newChannel = (slug: string, over: Partial<ChannelInput> = {}) =>
  api.createChannel({
    ...NEW_CHANNEL,
    slug,
    name: `Channel ${slug}`,
    ctaKeyword: "CODE",
    ...over,
  });
/** 13 s at a good level, with pauses. */
const recording = () =>
  new File(
    [
      wav(
        Float32Array.from({ length: 13 * 48_000 }, (_, i) =>
          i % 72_000 < 48_000 ? 0.3 * Math.sin(i / 35) : 0,
        ),
      ),
    ],
    "Quiet room.wav",
    { type: "audio/wav" },
  );

const speak = () => lab.speak();
const take = (name: string) => document.querySelector(`[aria-label="${name}"]`);

test("an AI voice: heard first, tuned, compared, saved and used on a channel", async () => {
  const channel = await newChannel("first");
  await render(api, "/voices");
  await until(() => expect(text()).toContain("No saved voice yet"));
  await until(() => expect(link("Channel first")).toBeTruthy());
  await click(link("Pick an AI voice"));
  await until(() => expect(button("Play Michael")).toBeTruthy());

  // The first time, the worker speaks it; it plays once it is there.
  await click(button("Play Michael"));
  expect(await speak()).toMatchObject({
    text: "Hi, I'm Michael. Undo your last commit in ten seconds.",
    voice: { voice: "am_michael" },
  });
  await until(() => expect(played).toHaveLength(1));
  await click(button("Stop Michael"));
  await click(button("Play Michael"));
  await until(() => expect(played).toHaveLength(2));
  expect(await api.voiceTakes()).toHaveLength(1);
  expect(take("Take 1")).toBeNull();

  await click(button("Show all 29 English voices"));
  await click(
    [...document.querySelectorAll(".voice-cards button")].find((b) =>
      b.textContent!.startsWith("Fable"),
    ),
  );
  await click(button("Show fewer"));
  expect(text()).toContain("AI voice · Fable");
  expect(text()).toContain("This AI voice has one tone");

  await type(field<HTMLTextAreaElement>("testLine"), "Squash, then push.");
  await type(field("speed"), "1.1");
  await type(field("word"), "npm");
  await type(field("say"), "N P M");
  await click(button("Add"));
  await click(button("Make a take"));
  await until(() => expect(take("Take 1")).toBeTruthy());
  const settings = { speed: 1.1, words: [{ word: "npm", say: "N P M" }] };
  expect(await speak()).toMatchObject({
    text: "Squash, then push.",
    voice: { voice: "bm_fable", settings },
  });
  await until(() => expect(text()).toContain("exactly as it is set now"));

  // Tone and speed are heard on the newest take at once; the pauses are not.
  await click(button("Play Take 1"));
  await until(() => expect(button("Stop Take 1")).toBeTruthy());
  await type(field("warmth"), "3");
  expect(text()).toContain("plays with your new tone and speed");
  await type(field("pauseMs"), "300");
  expect(text()).toContain("Make a take to hear it");
  await press("Enter", { metaKey: true });
  await until(() => expect(take("Take 2")).toBeTruthy());
  await speak();
  await until(() => expect(button("Play Take 2")).toBeTruthy());
  await click(button("Take 1 is a favourite"));
  expect(button("Take 1 is a favourite")!.ariaPressed ?? "true").toBe("true");
  await click(button("Use the settings of Take 1"));
  expect(field("warmth").value).toBe("0");
  expect(button("Use the settings of Take 1")!.textContent).toBe("In use");

  await press("s", { metaKey: true });
  await until(() => expect(dialog()).toBeTruthy());
  expect(field("voiceName").value).toBe("Fable");
  await type(field("voiceName"), "Fable, brisk");
  await click(button("Save"));
  await until(() => expect(location()).toMatch(/^\/voices\/[0-9a-f-]{36}$/));
  const [saved] = await api.voices();
  expect(saved).toMatchObject({
    name: "Fable, brisk",
    versions: [{ version: 1, config: { voice: "bm_fable", settings } }],
  });
  // Its takes followed it; the preview of Michael did not.
  await until(() => expect(take("Take 2")).toBeTruthy());
  expect(take("Take 3")).toBeNull();

  await click(button("Use on a channel"));
  await until(() => expect(button("Use it on Channel first")).toBeTruthy());
  await click(button("Use it on Channel first"));
  await until(() => expect(dialog()!.textContent).toContain("In use"));
  expect(await api.channel(channel.id)).toMatchObject({
    voiceVersionId: saved!.versions[0]!.id,
    voice: { voice: "bm_fable" },
  });
  await click(button("Close"));
  expect(text()).toContain("To delete it, first give Channel first another");
});

test("my voice: recorded or uploaded, chosen, heard and removed", async () => {
  await render(api, "/voices/new?from=clone");
  await until(() => expect(button("Record")).toBeTruthy());
  expect(button("Make a take")!.disabled).toBe(true);
  expect(button("Save this voice")!.disabled).toBe(true);

  await choose(
    field("sample"),
    new File([wav(new Float32Array(48_000))], "short.wav", {
      type: "audio/wav",
    }),
  );
  await until(() =>
    expect(alert()).toBe(
      "It is 1 seconds long. A sample needs at least 12, and 30 is better.",
    ),
  );
  await choose(field("sample"), recording());
  await until(() => expect(button("Remove Quiet room")).toBeTruthy());
  expect(text()).toContain("13 s · Clean");
  expect(alert()).toBeUndefined();
  const [sample] = await api.voiceSamples();
  await click(button("Play Quiet room"));
  await until(() => expect(played).toHaveLength(1));

  // A new sample is chosen at once.
  expect(text()).toContain("My voice · the accent of Michael");
  await type(field<HTMLSelectElement>("baseVoice"), "bm_george");
  expect(text()).toContain("My voice · the accent of George");
  await click(
    [...document.querySelectorAll(".choices button")].find((b) =>
      b.textContent!.startsWith("My own accent"),
    ),
  );
  await type(field("expressiveness"), "70");
  await click(button("Another take, same settings"));
  const mine = {
    source: "clone",
    sampleAssetIds: [sample!.id],
    delivery: "clone",
    settings: { expressiveness: 70, seed: 1 },
  };
  expect((await speak()).voice).toMatchObject(mine);
  await until(() => expect(text()).toContain("Variation 1"));

  // The microphone, as the browser gives it.
  const stop = vi.fn();
  const heard: MediaStreamConstraints[] = [];
  vi.stubGlobal("navigator", {
    ...navigator,
    mediaDevices: {
      getUserMedia: async (asked: MediaStreamConstraints) => {
        heard.push(asked);
        return { getTracks: () => [{ stop }] };
      },
    },
  });
  vi.stubGlobal(
    "MediaRecorder",
    class extends EventTarget {
      state = "inactive";
      mimeType = "audio/wav";
      start() {
        this.state = "recording";
      }
      stop() {
        this.state = "inactive";
        const data = Object.assign(new Event("dataavailable"), {
          data: recording(),
        });
        this.dispatchEvent(data);
        this.dispatchEvent(new Event("stop"));
      }
    },
  );
  await click(button("Record"));
  await until(() => expect(text()).toContain("Read this aloud"));
  await click(button("Cancel"));
  expect(stop).toHaveBeenCalled();
  await click(button("Record"));
  await until(() => expect(button("Stop and keep")).toBeTruthy());
  await click(button("Stop and keep"));
  await until(() => expect(text()).toContain("Recording, "));
  expect(heard[0]).toMatchObject({ audio: { noiseSuppression: false } });
  const added = (await api.voiceSamples()).find((s) => s.id !== sample!.id)!;
  await until(() => expect(button(`Remove ${added.name}`)).toBeTruthy());
  await click(button(`Remove ${added.name}`));
  await click(button("Remove the sample"));
  await until(() => expect(button(`Remove ${added.name}`)).toBeUndefined());
  expect(await api.voiceSamples()).toHaveLength(1);

  // The tested voice is saved, and its sample stays.
  await click(button("Save this voice"));
  expect(field("voiceName").value).toBe("My voice, English");
  await click(button("Save"));
  await until(() => expect(text()).toContain("My voice, English v1 is saved"));
  await until(() => expect(button("Remove Quiet room")!.disabled).toBe(true));
});

test("no microphone: says what to do", async () => {
  vi.stubGlobal("navigator", {
    ...navigator,
    mediaDevices: {
      getUserMedia: async () => {
        throw new DOMException("no", "NotAllowedError");
      },
    },
  });
  await render(api, "/voices/new?from=clone");
  await until(() => expect(button("Record")).toBeTruthy());
  await click(button("Record"));
  await until(() =>
    expect(alert()).toContain("The browser may not use the microphone"),
  );
});

test("versions: saved next to each other, opened again, left with a question", async () => {
  const input = { language: "en" as const, voice: HEART, takeIds: [] };
  const a = await api.createVoice({ name: "Calm", ...input });
  const other = await api.createVoice({ name: "Other", ...input });
  const channel = await newChannel("calm");
  await api.assignVoice(channel.id, a.versions[0]!.id);
  await render(api, `/voices/${a.id}`);
  await until(() => expect(button("Use on a channel")).toBeTruthy());
  await type(field("clarity"), "2");
  expect(text()).toContain("unsaved changes");
  await click(button("Discard"));
  expect(field("clarity").value).toBe("0");
  await type(field("clarity"), "2");
  await click(button("Save as v2"));
  await until(() => expect(button("Open version 2")).toBeTruthy());
  expect(text()).toContain(
    "Channel calm keeps the version it has until you change it",
  );
  await click(button("Open version 1"));
  expect(field("clarity").value).toBe("0");
  // An earlier version needs no saving: it can go on a channel as it is.
  await click(button("Use on a channel"));
  await until(() => expect(dialog()!.textContent).toContain("Use Calm v1 on"));
  await until(() => expect(dialog()!.textContent).toContain("In use"));
  await click(button("Close"));

  await click(button("Rename"));
  await type(field("voiceName"), "Other");
  await click(
    [...dialog()!.querySelectorAll("button")].find(
      (b) => b.textContent === "Rename",
    ),
  );
  await until(() => expect(alert()).toContain("a voice named Other exists"));
  await click(button("Cancel"));

  await type(field("warmth"), "-2");
  const toOther = () =>
    [...document.querySelectorAll(".voice-link")].find((l) =>
      l.textContent!.startsWith("Other"),
    );
  await click(toOther());
  await until(() => expect(text()).toContain("Leave without saving?"));
  await click(button("Cancel"));
  expect(location()).toBe(`/voices/${a.id}`);
  expect(field("warmth").value).toBe("-2");
  await click(toOther());
  await until(() => expect(button("Leave")).toBeTruthy());
  await click(button("Leave"));
  await until(() => expect(location()).toBe(`/voices/${other.id}`));

  await click(button("Delete the voice"));
  await click(
    [...dialog()!.querySelectorAll("button")].find(
      (b) => b.textContent === "Delete the voice",
    ),
  );
  await until(() => expect(text()).toContain("Other is deleted"));
  await until(() => expect(location()).toBe(`/voices/${a.id}`));
  expect((await api.voices()).map((v) => v.name)).not.toContain("Other");
});

test("starts from the voice a channel has; French has its own voices and lines", async () => {
  const voice = { ...HEART, voice: "ff_siwis", settings: { warmth: 1 } };
  const channel = await newChannel("bref", { language: "fr", voice });
  await render(api, `/channels/${channel.id}?tab=voice`);
  await until(() => expect(heading()).toBe("Channel bref"));
  await click(link("Hear it and tune it in Voices"));
  await until(() => expect(field("warmth").value).toBe("1"));
  expect(text()).toContain("AI voice · Siwis");
  expect(text()).toContain("The free engine has one French voice.");
  expect(field<HTMLTextAreaElement>("testLine").value).toContain("Contrôle R");
  await click(button("English"));
  expect(text()).toContain("AI voice · Heart");
  await click(button("French"));
  await click(button("Save this voice"));
  expect(field("voiceName").value).toBe("The voice of Channel bref");
  await click(button("Save"));
  await until(() =>
    expect(text()).toContain("The voice of Channel bref v1 is saved"),
  );
  // The page of the saved voice opens after the message.
  await until(() => expect(button("Use on a channel")).toBeTruthy());
  await click(button("Use on a channel"));
  await until(() => expect(button("Use it on Channel bref")).toBeTruthy());
  expect(dialog()!.textContent).not.toContain("Channel first");
});

test("a take can be stopped, and says when it failed; a wrong address says so", async () => {
  await render(api, "/voices/new");
  await until(() => expect(button("Make a take")).toBeTruthy());
  await click(button("Make a take"));
  await until(() => expect(take("Take 1")).toBeTruthy());
  await until(() => expect(button("Stop the voice test")).toBeTruthy());
  await click(button("Stop the voice test"));
  await click(button("Yes, stop it"));
  await until(() => expect(take("Take 1")).toBeNull());

  await click(button("Make a take"));
  await until(() => expect(take("Take 1")).toBeTruthy());
  const [failing] = await api.voiceTakes();
  await lab.db
    .update(voiceTake)
    .set({
      status: "failed",
      failure: { reason: "timeout", detail: "" },
    })
    .where(eq(voiceTake.id, failing!.id));
  await until(() =>
    expect(text()).toContain("It did not work: it took too long."),
  );
  await click(button("Delete Take 1"));
  await until(() => expect(take("Take 1")).toBeNull());
  await cleanup();

  await render(api, "/voices/00000000-0000-4000-8000-000000000000");
  await until(() => expect(text()).toContain("This voice does not exist"));
});

test("ADR-M31: a Linux worker offers Aiden in the Lab but cannot take a clone", async () => {
  const status = async () => ({
    ...(await api.status()),
    workers: [
      {
        id: "voice",
        runtime: "linux-cpu",
        commit: null,
        state: "idle" as const,
        lastSeenAt: new Date().toISOString(),
      },
    ],
  });
  await render({ ...api, status }, "/voices/new?from=clone");
  await until(() =>
    expect(text()).toContain("Cloned voices speak on the Mac only."),
  );
  expect(text()).not.toContain("New from my voice");
  expect(button("Make a take")?.hasAttribute("disabled")).toBe(true);
  await click(button("Choose an AI voice"));
  await until(() => expect(button("Play Aiden")).toBeTruthy());
  expect(button("My voice")).toBeFalsy();
});

// V17-11 (#498, FR-UI-13): on a tablet the two panels open over the page.
describe("on a tablet and a computer", () => {
  const stage = () => document.querySelector(".stage-body")!;
  const panel = () => document.querySelector(".overlay.panel");
  const inRail = (name: string) =>
    [...document.querySelectorAll(".voice-link")].find((a) =>
      a.textContent!.startsWith(name),
    );
  const pickSpeaker = (name: string) =>
    click(
      [...stage().querySelectorAll(".voice-cards button")].find((b) =>
        b.textContent!.startsWith(name),
      ),
    );

  test.each([768, 1024, 1280])(
    "at %i px a voice is made, saved and changed",
    async (width) => {
      windowOf(width);
      await render(api, "/voices/new");
      await until(() => expect(button("Play Emma")).toBeTruthy());
      expect(dialog()).toBeNull();
      // Who speaks, the sentence and Save need no panel; nor do the sliders.
      await pickSpeaker("Emma");
      await type(field<HTMLTextAreaElement>("testLine"), "Rebase first.");
      expect(stage().contains(field("warmth"))).toBe(width < 1280);
      await type(field("warmth"), "2");
      await click(button("Make a take"));
      expect(await speak()).toMatchObject({
        text: "Rebase first.",
        voice: { voice: "bf_emma", settings: { warmth: 2 } },
      });
      await until(() => expect(button("Play Take 1")).toBeTruthy());

      const name = `Emma at ${width}`;
      await click(button("Save this voice"));
      await type(field("voiceName"), name);
      await click(button("Save"));
      await until(() => expect(button("Use on a channel")).toBeTruthy());
      await type(field("clarity"), "1");
      await click(button("Save as v2"));
      await until(() => expect(text()).toContain(`${name} v2 is saved`));
      const saved = (await api.voices()).find((v) => v.name === name)!;
      expect(saved.versions.map((v) => v.config)).toMatchObject([
        { voice: "bf_emma", settings: { warmth: 2, clarity: 1 } },
        { voice: "bf_emma", settings: { warmth: 2 } },
      ]);

      // The rest is there too: an older version, and the other voices.
      if (width < 1280) await click(button("More settings"));
      await click(button("Open version 1"));
      expect(panel()).toBeNull();
      expect(field("clarity").value).toBe("0");
      if (width < 1280) await click(button("Your voices"));
      await click(inRail(name));
      expect(panel()).toBeNull();
    },
  );

  test("nothing typed or moved is lost when a panel closes or the window crosses 1280 px", async () => {
    const resize = windowOf(1024);
    await render(api, "/voices/new");
    await until(() => expect(button("Play Emma")).toBeTruthy());
    await type(field("speed"), "1.2");
    await click(button("Show all 29 English voices"));
    await click(button("More settings"));
    // Under the head, so that Save stays in reach.
    expect(panel()!.parentElement!.contains(button("Save this voice")!)).toBe(
      false,
    );
    await type(field("word"), "kubectl");
    await type(field("say"), "cube");
    await press("Escape");
    expect(panel()).toBeNull();
    const kept = () => {
      expect(field("word").value).toBe("kubectl");
      expect(field("say").value).toBe("cube");
      expect(field("speed").value).toBe("1.2");
      expect(button("Show fewer")).toBeTruthy();
    };
    await click(button("More settings"));
    kept();
    for (const width of [1280, 1024, 1440]) {
      await act(async () => resize(width));
      expect(panel()).toBeNull();
      if (width < 1280) await click(button("More settings"));
      kept();
    }
    await click(button("Add"));
    expect(text()).toContain("kubectl");
    expect(field("word").value).toBe("");
    // A computer keeps its panels, and needs no button for them.
    expect(button("More settings")).toBeUndefined();
    expect(document.querySelectorAll(".lab > aside")).toHaveLength(2);
  });

  test.each([768, 1024])(
    "at %i px my voice is saved from an uploaded sample, and Rename leaves the panel",
    async (width) => {
      windowOf(width);
      await render(api, "/voices/new");
      await until(() => expect(button("Your voices")).toBeTruthy());
      await click(button("Your voices"));
      await click(inRail("New from my voice"));
      await until(() => expect(button("Record")).toBeTruthy());
      expect(panel()).toBeNull();
      await choose(field("sample"), recording());
      await until(() =>
        expect(button("Save this voice")!.disabled).toBe(false),
      );
      await click(button("Save this voice"));
      await type(field("voiceName"), `Mine at ${width}`);
      await click(button("Save"));
      await until(() => expect(button("Use on a channel")).toBeTruthy());
      await click(button("More settings"));
      await click(button("Rename"));
      expect(panel()).toBeNull();
      expect(field("voiceName").value).toBe(`Mine at ${width}`);
      await click(button("Cancel"));
    },
  );
});
