import { PLATFORM_CAN, PostNumbers, type PostingPlatform } from "@media/schema";
import { beforeEach, describe, expect, test } from "vitest";
import type {
  PlatformPart,
  PostItem,
  Started,
  Who,
} from "../../src/posting/platform.js";

/** A platform under test, and what the world around it can do. */
export interface Rig {
  part: PlatformPart;
  who: Who;
  /** Another account, with good access. */
  other: Who;
  /** Access that is not good any more. */
  signedOut: Who;
  now(): number;
  /** Lets time pass. */
  wait(ms: number): void;
  /** What the worker does with the address of `start`. */
  sendFilm(upload: string): Promise<void>;
  /** The film of the next `start` cannot be used. */
  badFilm(): void;
  /** The next `publish` or `start` is done, and its answer gets lost. */
  loseAnswer(call: "start" | "publish"): void;
  /** The account is over the limit of the platform for its next `publish`. */
  overLimit(): void;
  /** The owner deletes this post at the platform. */
  lose(ref: string): void;
  /** How many posts the public sees. */
  online(): number;
}

const HOUR = 3_600_000;

/**
 * What every platform must do, the simulated ones and the real ones
 * (ADR-M20): the sender relies on nothing else.
 */
export function platformContract(
  platform: PostingPlatform,
  make: () => Rig,
): void {
  const can = PLATFORM_CAN[platform];
  const texts = Object.fromEntries(
    Object.keys(can.texts).map((field) => [field, `A ${field}. #one #two`]),
  );
  const item = (more: Partial<PostItem> = {}): PostItem => ({
    film: { url: "https://films.example/1.mp4", bytes: 1000 },
    coverUrl: can.cover === "link" ? "https://films.example/1.jpg" : null,
    texts,
    aiLabel: true,
    publishAt: null,
    ...more,
  });
  let rig: Rig;
  beforeEach(() => {
    rig = make();
  });
  const start = async (more?: Partial<PostItem>): Promise<Started> => {
    const started = await rig.part.start(rig.who, item(more));
    if (started.upload !== null) await rig.sendFilm(started.upload);
    return started;
  };
  /** Started, and prepared by the platform. */
  const held = async (more?: Partial<PostItem>) => {
    const started = await start(more);
    const look = await rig.part.look(rig.who, started);
    if (look.state !== "ready" && look.state !== "scheduled")
      throw new Error(`not prepared: ${look.state}`);
    return { started, ref: look.ref, state: look.state };
  };

  describe(`a platform: ${platform}`, () => {
    test("says what it can do", () => {
      expect(rig.part.platform).toBe(platform);
      expect(rig.part.can).toEqual(can);
      expect(rig.part.early !== null).toBe(can.early);
      expect(rig.part.cover !== null).toBe(can.cover === "upload");
    });

    test("shows nothing before `publish`, then one post with its link", async () => {
      const { started, ref, state } = await held();
      expect(started.upload !== null).toBe(can.film === "upload");
      expect(state).toBe("ready");
      expect(rig.online()).toBe(0);
      await rig.part.publish(rig.who, ref, item());
      const look = await rig.part.look(rig.who, started);
      if (look.state !== "online") throw new Error(look.state);
      expect(look.link).toMatch(/^https:\/\//);
      expect(await rig.part.find(rig.who, look.link)).toBe(look.ref);
      expect(rig.online()).toBe(1);
    });

    test("published twice, it is online once", async () => {
      const { ref } = await held();
      await rig.part.publish(rig.who, ref, item());
      await rig.part.publish(rig.who, ref, item());
      expect(rig.online()).toBe(1);
    });

    test("a lost answer to `publish` is found by looking", async () => {
      const { started, ref } = await held();
      rig.loseAnswer("publish");
      await expect(
        rig.part.publish(rig.who, ref, item()),
      ).rejects.toMatchObject({
        problem: "no_answer",
      });
      expect(await rig.part.look(rig.who, started)).toMatchObject({
        state: "online",
      });
      expect(rig.online()).toBe(1);
    });

    test("a lost answer to `start` leaves nothing online", async () => {
      rig.loseAnswer("start");
      await expect(start()).rejects.toMatchObject({ problem: "no_answer" });
      rig.wait(48 * HOUR);
      expect(rig.online()).toBe(0);
    });

    test("a film it cannot use is refused, and never online", async () => {
      rig.badFilm();
      const started = await start();
      expect(await rig.part.look(rig.who, started)).toEqual({
        state: "refused",
        problem: "film_refused",
      });
      expect(rig.online()).toBe(0);
    });

    test("over its limit it says when to try again", async () => {
      const { started, ref } = await held();
      rig.overLimit();
      const error = await rig.part
        .publish(rig.who, ref, item())
        .catch((e) => e);
      expect(error).toMatchObject({ problem: "limit" });
      expect(error.retryAt.getTime()).toBeGreaterThan(rig.now());
      expect(await rig.part.look(rig.who, started)).toMatchObject({
        state: "ready",
      });
    });

    test("an old access asks for a new sign-in, and no error shows it", async () => {
      const calls = [
        () => rig.part.renew(rig.signedOut),
        () => rig.part.account(rig.signedOut),
        () => rig.part.start(rig.signedOut, item()),
        () => rig.part.look(rig.signedOut, { ref: "1", upload: null }),
        () => rig.part.publish(rig.signedOut, "1", item()),
        () => rig.part.find(rig.signedOut, "https://example.org"),
        () => rig.part.numbers(rig.signedOut, "1"),
      ];
      for (const call of calls) {
        const error = await call().catch((e) => e);
        expect(error).toMatchObject({ problem: "sign_in" });
        expect(`${error.stack}${JSON.stringify(error)}`).not.toContain(
          rig.signedOut.secret,
        );
      }
    });

    test("renews its access, and says who the account is", async () => {
      const access = await rig.part.renew(rig.who);
      const who = { ...rig.who, secret: access.secret };
      if (access.endsAt)
        expect(access.endsAt.getTime()).toBeGreaterThan(rig.now());
      const account = await rig.part.account(who);
      expect(account.name).not.toBe("");
      expect(account.followers).not.toBeUndefined();
    });

    test("does not have what it was never given", async () => {
      expect(
        await rig.part.look(rig.who, { ref: "nothing", upload: null }),
      ).toEqual({ state: "gone" });
      expect(
        await rig.part.find(rig.who, "https://example.org/else"),
      ).toBeNull();
    });

    test("no other account finds it, publishes it or takes it back", async () => {
      const { started, ref } = await held();
      const { other } = rig;
      expect(await rig.part.look(other, started)).toEqual({ state: "gone" });
      await expect(rig.part.publish(other, ref, item())).rejects.toMatchObject({
        problem: "refused",
      });
      await rig.part.early?.takeBack(other, ref).catch(() => undefined);
      expect(rig.online()).toBe(0);
      expect(await rig.part.look(rig.who, started)).toMatchObject({
        state: "ready",
      });
      await rig.part.publish(rig.who, ref, item());
      const look = await rig.part.look(rig.who, started);
      if (look.state !== "online") throw new Error(look.state);
      expect(await rig.part.find(other, look.link)).toBeNull();
    });

    test("gives numbers, with null for what it does not tell", async () => {
      const { started, ref } = await held();
      await rig.part.publish(rig.who, ref, item());
      rig.wait(72 * HOUR);
      const look = await rig.part.look(rig.who, started);
      if (look.state !== "online") throw new Error(look.state);
      const numbers = PostNumbers.parse(
        await rig.part.numbers(rig.who, look.ref),
      );
      expect(numbers.views).not.toBeNull();
      expect(Object.values(numbers)).toContain(null);
    });

    test("a post that was deleted there: no numbers, and `look` says gone", async () => {
      const { started, ref } = await held();
      await rig.part.publish(rig.who, ref, item());
      const look = await rig.part.look(rig.who, started);
      if (look.state !== "online") throw new Error(look.state);
      rig.lose(look.ref);
      await expect(rig.part.numbers(rig.who, look.ref)).rejects.toMatchObject({
        problem: "refused",
      });
      expect(
        await rig.part.look(rig.who, { ref: look.ref, upload: null }),
      ).toEqual({ state: "gone" });
    });

    const tooLong = Object.entries(can.texts).filter(([, max]) => max !== null);
    test.runIf(tooLong.length > 0)(
      "refuses a text that is too long",
      async () => {
        for (const [field, max] of tooLong)
          await expect(
            start({ texts: { ...texts, [field]: "a".repeat(max! + 1) } }),
          ).rejects.toMatchObject({ problem: "text_refused" });
      },
    );

    test.runIf(can.cover === "upload")(
      "gives an address for the cover of a video it has",
      async () => {
        const { ref } = await held();
        const file = { bytes: 10, mime: "image/jpeg" };
        expect(await rig.part.cover!(rig.who, ref, file)).toMatch(
          /^https:\/\//,
        );
      },
    );

    describe.runIf(can.early)("before its hour", () => {
      const early = () => rig.part.early!;
      const planned = () => held({ publishAt: new Date(rig.now() + 4 * HOUR) });

      test("it publishes by itself at the hour, not before", async () => {
        const { started, state } = await planned();
        expect(state).toBe("scheduled");
        rig.wait(3 * HOUR);
        expect(rig.online()).toBe(0);
        rig.wait(HOUR);
        expect(await rig.part.look(rig.who, started)).toMatchObject({
          state: "online",
        });
        expect(rig.online()).toBe(1);
      });

      test("it can be moved, with another text", async () => {
        const { ref } = await planned();
        await early().change(rig.who, ref, {
          publishAt: new Date(rig.now() + 8 * HOUR),
          texts,
        });
        rig.wait(7 * HOUR);
        expect(rig.online()).toBe(0);
        rig.wait(HOUR);
        expect(rig.online()).toBe(1);
      });

      // How the Studio does it: a video that got lost on the way has no hour.
      test("one without an hour gets it later, and stays hidden until then", async () => {
        const { started, ref, state } = await held();
        expect(state).toBe("ready");
        rig.wait(48 * HOUR);
        expect(rig.online()).toBe(0);
        const publishAt = new Date(rig.now() + HOUR);
        await early().change(rig.who, ref, { publishAt, texts });
        await early().change(rig.who, ref, { publishAt, texts });
        expect(await rig.part.look(rig.who, started)).toMatchObject({
          state: "scheduled",
        });
        rig.wait(HOUR);
        expect(rig.online()).toBe(1);
      });

      test("the owner has a place to do it by hand", () => {
        expect(early().manage("1")).toMatch(/^https:\/\//);
      });

      test("taken back, it never goes online", async () => {
        const { started, ref } = await planned();
        await early().takeBack(rig.who, ref);
        await early().takeBack(rig.who, ref);
        expect(await rig.part.look(rig.who, started)).toEqual({
          state: "gone",
        });
        rig.wait(48 * HOUR);
        expect(rig.online()).toBe(0);
      });

      // The Studio looks first; the hour can still come on the way.
      test("what the public sees is not deleted by a take-back", async () => {
        const { started, ref } = await planned();
        rig.wait(4 * HOUR);
        await expect(early().takeBack(rig.who, ref)).rejects.toMatchObject({
          problem: "refused",
        });
        expect(await rig.part.look(rig.who, started)).toMatchObject({
          state: "online",
        });
        expect(rig.online()).toBe(1);
      });

      test("it can go online at once, and not again at its hour", async () => {
        const { ref } = await planned();
        await rig.part.publish(rig.who, ref, item());
        expect(rig.online()).toBe(1);
        rig.wait(5 * HOUR);
        expect(rig.online()).toBe(1);
      });
    });
  });
}
