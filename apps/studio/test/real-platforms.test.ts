import { afterAll, beforeAll } from "vitest";
import type { Platforms, Who } from "../src/posting/platform.js";
import { realPlatforms } from "../src/posting/real/index.js";
import {
  APP,
  CLIENT,
  FakeServer,
  type FakePlatforms,
} from "./helpers/fake-platforms.js";
import { platformContract, type Rig } from "./helpers/platform-contract.js";

// V13-9 (#373, FR-PO-8): the real parts pass the shared tests against a local
// server that answers as the platforms document it.

const server = new FakeServer();
beforeAll(() => server.start());
afterAll(() => server.stop());

function lab(): { world: FakePlatforms; platforms: Platforms } {
  const world = server.world();
  return {
    world,
    platforms: realPlatforms(
      { meta: APP, google: CLIENT },
      { fetchImpl: server.fetch(world), now: () => world.now },
    )!,
  };
}
const rig = (
  world: FakePlatforms,
  who: Who,
  other: Who,
  more: Pick<Rig, "part" | "loseAnswer" | "overLimit" | "lose" | "online"> &
    Partial<Rig>,
): Rig => ({
  who,
  other,
  signedOut: { ...who, secret: "ended-access" },
  now: () => world.now,
  wait: (ms) => world.wait(ms),
  badFilm: () => world.badFilm(),
  sendFilm: () => Promise.reject(new Error("it fetches the film itself")),
  ...more,
});

platformContract("instagram", () => {
  const { world, platforms } = lab();
  return rig(
    world,
    { externalId: "801", secret: "page-access-1" },
    { externalId: "802", secret: "page-access-2" },
    {
      part: platforms.parts.instagram,
      loseAnswer: (call) =>
        world.next(
          call === "start" ? /^POST .*\/media\?/ : /media_publish/,
          "lose",
        ),
      overLimit: () =>
        world.next(/media_publish/, {
          status: 403,
          body: { error: { code: 9, error_subcode: 2207042 } },
        }),
      lose: (ref) => {
        world.igPosts = world.igPosts.filter((p) => p.id !== ref);
      },
      online: () => world.igPosts.length,
    },
  );
});

platformContract("facebook", () => {
  const { world, platforms } = lab();
  return rig(
    world,
    { externalId: "901", secret: "page-access-1" },
    { externalId: "902", secret: "page-access-2" },
    {
      part: platforms.parts.facebook,
      loseAnswer: (call) =>
        world.next(
          call === "start" ? /upload_phase=start/ : /upload_phase=finish/,
          "lose",
        ),
      overLimit: () =>
        world.next(/upload_phase=finish/, {
          status: 400,
          body: { error: { code: 613 } },
        }),
      lose: (ref) => {
        world.reels = world.reels.filter((r) => !ref.endsWith(`.${r.id}`));
      },
      online: () => world.reels.filter((r) => r.publishedAt !== null).length,
    },
  );
});

platformContract("youtube_shorts", () => {
  const { world, platforms } = lab();
  return rig(
    world,
    { externalId: "UC-one", secret: "refresh-1" },
    { externalId: "UC-two", secret: "refresh-2" },
    {
      part: platforms.parts.youtube_shorts,
      // As the worker does it: only the address, and no access.
      sendFilm: async (upload) => {
        const response = await server.fetch(world)(upload, {
          method: "PUT",
          headers: { "content-range": "bytes 0-999/1000" },
          body: "a".repeat(1000),
        });
        await response.body?.cancel();
      },
      loseAnswer: (call) =>
        world.next(
          call === "start" ? /^POST .*\/upload\// : /^PUT .*v3\/videos/,
          "lose",
        ),
      overLimit: () =>
        world.next(/^PUT .*v3\/videos/, {
          status: 403,
          body: { error: { errors: [{ reason: "quotaExceeded" }] } },
        }),
      lose: (ref) => {
        world.tubes = world.tubes.filter((v) => v.id !== ref);
      },
      online: () => world.publicTubes.length,
    },
  );
});
