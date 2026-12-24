import type { VoiceConfig } from "@media/schema";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  checkSample,
  decode,
  qualityOf,
  wav,
} from "../../src/web/recording.js";
import { TakePlayer } from "../../src/web/take-player.js";
import {
  configOf,
  draftOf,
  inLanguage,
  newDraft,
  settingsLine,
  since,
  speakerLine,
  withVoice,
} from "../../src/web/voice-draft.js";

// The parts of the Voice Lab that need no page (V12-07b).

const HEART: VoiceConfig = {
  source: "library",
  engine: "kokoro",
  voice: "af_heart",
};
const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const ME: VoiceConfig = {
  source: "clone",
  engine: "chatterbox",
  sampleAssetIds: [A, B],
};

afterEach(() => vi.unstubAllGlobals());

describe("the draft", () => {
  test("a saved voice comes back as it was, without what says nothing", () => {
    const tuned = { ...HEART, settings: { warmth: 2, speed: 1.1 } };
    expect(configOf(draftOf(tuned, "en"))).toEqual(tuned);
    expect(
      configOf(draftOf({ ...HEART, settings: { warmth: 0 } }, "en")),
    ).toEqual(HEART);
    expect(configOf(draftOf(ME, "en"))).toEqual(ME);
  });

  test("the reference among the samples becomes the only one", () => {
    const old = { ...ME, settings: { reference: B, warmth: 1 } };
    expect(configOf(draftOf(old, "fr"))).toEqual({
      ...ME,
      sampleAssetIds: [B],
      settings: { warmth: 1 },
    });
  });

  test("going to the other source and back loses nothing", () => {
    const mine = draftOf({ ...ME, delivery: "clone" }, "en");
    const back = { ...withVoice(mine, HEART), source: "clone" as const };
    expect(configOf(back)).toEqual({ ...ME, delivery: "clone" });
  });

  test("another language brings a voice that speaks it", () => {
    const fr = inLanguage(newDraft("library", "en"), "fr");
    expect(fr.voice).toBe("ff_siwis");
    expect(inLanguage(fr, "fr").voice).toBe("ff_siwis");
    expect(inLanguage(fr, "en").voice).toBe("af_heart");
  });

  test("says who speaks and what is set", () => {
    expect(speakerLine(HEART, "en")).toBe("AI voice · Heart");
    expect(speakerLine(ME, "en")).toBe("My voice · the accent of Michael");
    expect(speakerLine({ ...ME, delivery: "clone" }, "en")).toBe(
      "My voice · my own accent",
    );
    expect(speakerLine(ME, "fr")).toBe("My voice");
    expect(settingsLine(HEART, "en")).toBe("No changes to the voice");
    expect(
      settingsLine(
        {
          ...ME,
          settings: {
            warmth: 2,
            clarity: -1,
            noiseReduction: 21,
            seed: 3,
            words: [{ word: "npm", say: "N P M" }],
          },
        },
        "fr",
      ),
    ).toBe(
      "Warmth +2 · Clarity -1 · Noise reduction Strong · Variation 3 · 1 word",
    );
  });

  test("knows what the player can imitate, and what needs a new take", () => {
    const take = {
      language: "en" as const,
      voice: { ...HEART, settings: { speed: 1, warmth: 1 } },
    };
    const set = (settings: object) => since(take, { ...HEART, settings });
    expect(set({ speed: 1, warmth: 1 }).same).toBe(true);
    expect(set({ speed: 1.2, clarity: 2 })).toEqual({
      same: false,
      tone: { warmth: -1, clarity: 2, rate: 1.2 },
    });
    // The channel's pace is not a speed the player knows.
    expect(set({ warmth: 1 }).tone).toBeNull();
    expect(set({ speed: 1, warmth: 1, pauseMs: 300 }).tone).toBeNull();
    expect(since(take, { ...HEART, voice: "am_adam" }).tone).toBeNull();
  });
});

describe("samples", () => {
  const RATE = 48_000;
  /** Speech-like: 1 s of tone, then 0.5 s of its background. */
  const sound = (seconds: number, loud: number, floor: number) =>
    Float32Array.from({ length: seconds * RATE }, (_, i) => {
      const level = (i / RATE) % 1.5 < 1 ? loud : floor;
      return level * Math.sin((2 * Math.PI * 220 * i) / RATE);
    });

  test("the quality says what is wrong with a recording", () => {
    expect(qualityOf(sound(6, 0.3, 0.001))).toBe("clean");
    expect(qualityOf(sound(6, 0.005, 0.0001))).toBe("quiet");
    expect(qualityOf(sound(6, 0.3, 0.1))).toBe("noisy");
    expect(
      qualityOf(sound(6, 3, 0).map((s) => Math.max(-1, Math.min(1, s)))),
    ).toBe("clipped");
  });

  /** Reads back what `wav` writes, on two channels. */
  const browser = () =>
    vi.stubGlobal(
      "OfflineAudioContext",
      class {
        async decodeAudioData(bytes: ArrayBuffer) {
          const view = new DataView(bytes);
          if (view.byteLength < 44) throw new Error("EncodingError");
          const data = Float32Array.from(
            { length: (view.byteLength - 44) / 2 },
            (_, i) => view.getInt16(44 + i * 2, true) / 0x7fff,
          );
          return { numberOfChannels: 2, getChannelData: () => data };
        }
      },
    );

  test("a recording is kept as WAV; its length is checked", async () => {
    browser();
    const long = sound(13, 0.3, 0.001);
    const file = wav(long);
    expect([file.type, file.size]).toEqual(["audio/wav", 44 + 13 * RATE * 2]);
    expect((await decode(file))[500]).toBeCloseTo(long[500]!, 3);
    expect(await checkSample(file)).toEqual({
      durationMs: 13_000,
      quality: "clean",
    });
    await expect(checkSample(wav(sound(5, 0.3, 0)))).rejects.toThrow(
      "It is 5 seconds long. A sample needs at least 12, and 30 is better.",
    );
    await expect(checkSample(new Blob(["text"]))).rejects.toThrow(
      "no sound the browser can read",
    );
    const huge = { size: 101 * 1024 * 1024 } as Blob;
    await expect(checkSample(huge)).rejects.toThrow("over 100 MB");
  });
});

describe("the player", () => {
  test("shapes the tone and the speed, and stops at the end or on an error", async () => {
    class Element extends EventTarget {
      src = "";
      playbackRate = 1;
      defaultPlaybackRate = 1;
      duration = 4;
      currentTime = 1;
      play = vi.fn(async () => undefined);
      pause = vi.fn();
    }
    const element = new Element();
    vi.stubGlobal("Audio", function () {
      return element;
    });
    vi.stubGlobal("requestAnimationFrame", () => 1);
    vi.stubGlobal("cancelAnimationFrame", () => undefined);
    const filters: { frequency: { value: number }; gain: { value: number } }[] =
      [];
    const node = () => {
      const made = {
        type: "",
        frequency: { value: 0 },
        Q: { value: 0 },
        gain: { value: 0 },
        connect: (to: unknown) => to,
      };
      return made;
    };
    vi.stubGlobal(
      "AudioContext",
      class {
        destination = {};
        resume = async () => undefined;
        createMediaElementSource = node;
        createBiquadFilter = () => {
          const filter = node();
          filters.push(filter);
          return filter;
        };
      },
    );
    const player = new TakePlayer();
    const failed = vi.fn();
    const start = (key: string) =>
      player.toggle(key, async () => `/${key}.wav`, {
        tone: { warmth: 2, clarity: -2, rate: 1.25 },
        onError: failed,
      });
    await start("a");
    expect(element.src).toBe("/a.wav");
    expect(player.state).toEqual({ key: "a", loading: false, progress: 0.25 });
    expect(filters.map((f) => [f.frequency.value, f.gain.value])).toEqual([
      [250, 3],
      [3_500, -2.5],
    ]);
    expect(element.playbackRate).toBe(1.25);

    // Another sound takes its place; the same one again stops it.
    await start("b");
    expect(player.state.key).toBe("b");
    await start("b");
    expect(player.state.key).toBeNull();

    // One that loads late does not take the place of the next one.
    let load: (url: string) => void = () => undefined;
    const late = player.toggle(
      "late",
      () => new Promise<string>((resolve) => (load = resolve)),
      { onError: failed },
    );
    await start("b");
    load("/late.wav");
    await late;
    expect([player.state.key, element.src]).toEqual(["b", "/b.wav"]);

    await start("a");
    element.dispatchEvent(new Event("ended"));
    expect(player.state.key).toBeNull();
    await start("a");
    element.dispatchEvent(new Event("error"));
    expect(player.state.key).toBeNull();
    expect(failed).toHaveBeenCalledWith(
      new Error("the file could not be read"),
    );
    element.play.mockRejectedValueOnce(new Error("no codec"));
    await start("a");
    expect(failed).toHaveBeenLastCalledWith(new Error("no codec"));
    expect(player.state.key).toBeNull();
  });
});
