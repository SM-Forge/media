// @vitest-environment jsdom
import { randomUUID } from "node:crypto";
import type { BlindTest, BlindTestCreate, VoiceConfig } from "@media/schema";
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
import { voiceTake } from "../../src/db/schema.js";
import type { ApiError, StudioApi } from "../../src/web/api.js";
import { NEW_CHANNEL } from "../../src/web/channel-form.js";
import { startLab } from "../helpers/lab.js";
import {
  button,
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

// V12-07c (PRD FR-VO-9): the owner votes between two voices without knowing
// which one speaks, against a real Studio. The test plays the worker.

const HEART: VoiceConfig = {
  source: "library",
  engine: "kokoro",
  voice: "af_heart",
};
const warm = (warmth: number): VoiceConfig => ({
  ...HEART,
  settings: { warmth },
});

let lab: Awaited<ReturnType<typeof startLab>>;
let api: StudioApi;
beforeAll(async () => {
  lab = await startLab();
  api = lab.api;
}, 60_000);
afterAll(() => lab?.stop());
let played: string[] = [];
beforeEach(() => {
  played = [];
  vi.spyOn(HTMLMediaElement.prototype, "play").mockImplementation(
    async function (this: HTMLMediaElement) {
      played.push(this.src);
    },
  );
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockReturnValue(undefined);
});
afterEach(async () => {
  await cleanup();
  vi.restoreAllMocks();
});

const save = (name: string, voice: VoiceConfig) =>
  api.createVoice({ name, language: "en", voice, takeIds: [] });
const refusal = async (promise: Promise<unknown>) =>
  promise.then(
    () => 0,
    (error: ApiError) => error.status,
  );

describe("the Studio keeps the secret", () => {
  test("nothing it says before the last vote names a voice; the order is drawn", async () => {
    const calm = await save("Calm", warm(2));
    const input: BlindTestCreate = {
      language: "en",
      entries: [
        { versionId: calm.versions[0]!.id },
        { libraryVoice: "bm_george" },
      ],
      sentences: Array.from({ length: 8 }, (_, i) => `Sentence ${i}.`),
    };
    const made = await api.createBlindTest(input);
    const secret = (t: BlindTest) => {
      const said = JSON.stringify(t);
      for (const word of ["Calm", "george", "George", calm.versions[0]!.id])
        expect(said).not.toContain(word);
      expect(t.entries).toBeNull();
      expect(t.rounds.every((r) => r.a === null)).toBe(true);
    };
    secret(made);
    expect(made).toMatchObject({ state: "running", made: 0, total: 16 });

    // Both voices of a round are made one after the other, at the same pace.
    const first = await lab.speak();
    expect((await api.blindTest(made.id)).rounds[0]!.sounds).toBeNull();
    expect(await refusal(api.voteBlind(made.id, { round: 0, vote: "a" }))).toBe(
      409,
    );
    const second = await lab.speak();
    expect([first.text, second.text]).toEqual(["Sentence 0.", "Sentence 0."]);
    expect(second.pace).toEqual(first.pace);
    for (let i = 2; i < 16; i += 1) await lab.speak();
    // They are not listed as takes either: those say who speaks.
    expect(await api.voiceTakes()).toEqual([]);

    expect(await refusal(api.voteBlind(made.id, { round: 3, vote: "a" }))).toBe(
      409,
    );
    for (let round = 0; round < 8; round += 1) {
      secret(await api.blindTest(made.id));
      for (const t of await api.blindTests()) secret(t);
      await api.voteBlind(made.id, { round, vote: "a" });
    }
    const done = await api.blindTest(made.id);
    expect(done.state).toBe("done");
    expect(done.entries!.map((e) => [e.name, e.versionId])).toEqual([
      ["Calm v1", calm.versions[0]!.id],
      ["George", null],
    ]);
    // Voting A every time: each voice won the rounds it was A in.
    const wins = [0, 1].map((e) => done.rounds.filter((r) => r.a === e).length);
    expect(done.entries!.map((e) => e.wins)).toEqual(wins);
    for (const r of done.rounds) {
      const [take] = await lab.db
        .select()
        .from(voiceTake)
        .where(eq(voiceTake.audioAssetId, r.sounds!.a));
      expect(take!.config).toEqual(done.entries![r.a!]!.voice);
    }
    expect(await refusal(api.voteBlind(made.id, { round: 0, vote: "b" }))).toBe(
      409,
    );
    const { events } = await api.events({});
    expect(events[0]).toMatchObject({ type: "voice_test_done" });
    await api.deleteBlindTest(made.id);
    expect(await refusal(api.blindTest(made.id))).toBe(404);
  });

  test("refused: the same voice twice, another language, an unknown one", async () => {
    const same = await save("Plain", HEART);
    const start = (...entries: BlindTestCreate["entries"]) =>
      refusal(
        api.createBlindTest({ language: "en", entries, sentences: ["Hi."] }),
      );
    const heart = { libraryVoice: "af_heart" };
    expect(await start({ versionId: same.versions[0]!.id }, heart)).toBe(422);
    expect(await start(heart, { libraryVoice: "ff_siwis" })).toBe(422);
    expect(await start(heart, { versionId: randomUUID() })).toBe(422);
    const nobody = randomUUID();
    expect(await refusal(api.deleteBlindTest(nobody))).toBe(404);
    expect(await refusal(api.voteBlind(nobody, { round: 0, vote: "a" }))).toBe(
      404,
    );
  });
});

test("the owner picks voices and sentences, votes, and uses the winner", async () => {
  const channel = await api.createChannel({
    ...NEW_CHANNEL,
    slug: "blind",
    name: "Blind",
    ctaKeyword: "CODE",
  });
  const brisk = await save("Brisk", warm(1));
  await api.addVoiceVersion(brisk.id, warm(3));
  await render(api, `/voices/${brisk.id}`);
  await until(() => expect(link("Blind test")).toBeTruthy());
  await click(link("Blind test"));
  await until(() => expect(text()).toContain("Which voices?"));
  expect(button("Start, 4 rounds")!.disabled).toBe(true);

  const { versions } = (await api.voices()).find((v) => v.id === brisk.id)!;
  await click(field(`voice-${versions[0]!.id}`));
  await type(field<HTMLSelectElement>("moreVoices"), "bf_emma");
  expect(field("voice-bf_emma").checked).toBe(true);
  // Two are enough.
  expect(field("voice-af_heart").disabled).toBe(true);
  for (const n of [4, 3]) await click(button(`Remove sentence ${n}`));
  // A pasted break does not split it, and the box is as tall as all of it.
  await type(field<HTMLTextAreaElement>("sentence-0"), "Squash,\n  then push.");
  expect(field<HTMLTextAreaElement>("sentence-0").value).toBe(
    "Squash, then push.",
  );
  expect(
    field<HTMLTextAreaElement>("sentence-0").parentElement!.dataset.text,
  ).toBe("Squash, then push.");
  await click(button("Add a sentence"));
  await type(field<HTMLTextAreaElement>("sentence-2"), "Rebase first.");
  expect(text()).toContain("about 1 min");
  await click(button("Start, 3 rounds"));
  await until(() => expect(heading()).toBe("Which one sounds better?"));
  await until(() => expect(text()).toContain("making the sounds: 0 of 6"));
  for (let i = 0; i < 6; i += 1) await lab.speak();

  // They always prefer Emma, whichever side she is on.
  const id = location().split("/").at(-1)!;
  const takes = await lab.db
    .select()
    .from(voiceTake)
    .where(eq(voiceTake.blindTestId, id));
  const emma = new Set(
    takes
      .filter(
        (t) => t.config.source === "library" && t.config.voice === "bf_emma",
      )
      .map((t) => t.audioAssetId),
  );
  for (let i = 0; i < 3; i += 1) {
    await until(() => expect(text()).toContain(`${i + 1} / 3`));
    await until(() => expect(button("Play A")).toBeTruthy());
    expect(text()).not.toMatch(/Emma|Brisk/);
    const { rounds } = await api.blindTest(id);
    if (i === 0) {
      expect(text()).toContain("“Squash, then push.”");
      await click(button("Play A"));
      await until(() => expect(played).toHaveLength(1));
      await click(button("Play B"));
      await until(() => expect(played).toHaveLength(2));
    }
    await click(
      button(
        i === 1
          ? "No preference"
          : `${emma.has(rounds[i]!.sounds!.a) ? "A" : "B"} sounds better`,
      ),
    );
  }
  await until(() => expect(heading()).toBe("Emma wins"));
  expect(text()).toContain("Brisk v2: 0 · Emma: 2 · no preference: 1");
  expect(text()).toContain("You preferred Emma");
  await click(button("Play Brisk v2, sentence 1"));
  await until(() => expect(played).toHaveLength(3));

  // An AI voice as it is gets saved first; a second time finds it again.
  await click(button("Use Emma on a channel"));
  await until(() => expect(button("Use it on Blind")).toBeTruthy());
  await click(button("Use it on Blind"));
  await until(() => expect(dialog()!.textContent).toContain("In use"));
  await click(button("Close"));
  await click(button("Use Emma on a channel"));
  await until(() => expect(dialog()).toBeTruthy());
  const emmas = (await api.voices()).filter((v) => v.name === "Emma");
  expect(emmas).toHaveLength(1);
  expect(await api.channel(channel.id)).toMatchObject({
    voiceVersionId: emmas[0]!.versions[0]!.id,
  });
  await click(button("Close"));

  await click(link("Run another test"));
  await until(() => expect(text()).toContain("Earlier tests"));
  await click(
    [...document.querySelectorAll("a.row")].find((a) =>
      a.textContent!.startsWith("Emma wins"),
    ),
  );
  await until(() => expect(button("Delete")).toBeTruthy());
  await click(button("Delete"));
  await click(button("Delete the test"));
  await until(() => expect(location()).toBe("/voices/blind-test"));
  await until(() => expect(text()).not.toContain("Emma wins"));
});

test("a test that cannot go on says so, and can be stopped", async () => {
  const made = await api.createBlindTest({
    language: "fr",
    entries: [
      {
        versionId: (
          await api.createVoice({
            name: "Chaude",
            language: "fr",
            voice: { ...warm(2), voice: "ff_siwis" } as VoiceConfig,
            takeIds: [],
          })
        ).versions[0]!.id,
      },
      { libraryVoice: "ff_siwis" },
    ],
    sentences: ["Bonjour."],
  });
  await lab.db
    .update(voiceTake)
    .set({ status: "failed" })
    .where(eq(voiceTake.blindTestId, made.id));
  await render(api, `/voices/blind-test/${made.id}`);
  expect(
    [...document.querySelectorAll(".crumbs a")].map((a) =>
      a.getAttribute("href"),
    ),
  ).toEqual(["/inbox", "/voices", "/voices/blind-test"]);
  await until(() =>
    expect(text()).toContain("A sound of this test is missing"),
  );
  await click(button("Stop the test"));
  await click(button("Yes, stop it"));
  await until(() => expect(text()).toContain("Which voices?"));
  await click(button("French"));
  expect(field("sentence-0").value).toContain("Contrôle R");
  expect(await refusal(api.blindTest(made.id))).toBe(404);
});
