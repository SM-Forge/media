import { PLATFORM_CAN, type PostingPlatform } from "@media/schema";
import {
  PlatformError,
  type PlatformPart,
  type Platforms,
  type SignIn,
} from "../platform.js";
import { BufferClient } from "./buffer.js";
import { BufferNumbers } from "./buffer-numbers.js";
import { bufferPosts } from "./buffer-posts.js";
import { Facebook } from "./facebook.js";
import type { Fetch } from "./http.js";
import { Instagram } from "./instagram.js";
import { Meta, MetaSignIn, type MetaKeys } from "./meta.js";
import { google, type GoogleKeys } from "./youtube.js";

// The real platforms (V13-9, ADR-M23). Each company switches on with its own
// keys; one without them is never called.

export interface RealKeys {
  buffer?: boolean;
  meta?: MetaKeys | undefined;
  google?: GoogleKeys | undefined;
}

/**
 * A platform whose keys are gone. An account of it can still be there, with
 * videos: "no answer" decides nothing about them, and they wait for the keys.
 */
function off(platform: PostingPlatform): PlatformPart {
  const no = () => Promise.reject(new PlatformError(platform, "no_answer"));
  const can = PLATFORM_CAN[platform];
  return {
    platform,
    can,
    renew: no,
    account: no,
    start: no,
    look: no,
    publish: no,
    cover: can.cover === "upload" ? no : null,
    early: can.early
      ? {
          manage: () => "https://studio.youtube.com/",
          change: no,
          takeBack: no,
        }
      : null,
    find: no,
    numbers: no,
  };
}

/** Undefined without any key: then no account can be connected, and nothing is called. */
export function realPlatforms(
  keys: RealKeys,
  {
    fetchImpl = fetch,
    now = Date.now,
  }: { fetchImpl?: Fetch; now?: () => number } = {},
): Platforms | undefined {
  if (!keys.meta && !keys.google && !keys.buffer) return undefined;
  const parts: Platforms["parts"] = {
    tiktok: off("tiktok"),
    instagram: off("instagram"),
    facebook: off("facebook"),
    youtube_shorts: off("youtube_shorts"),
  };
  const signIns: SignIn[] = [];
  if (keys.meta) {
    const meta = new Meta(keys.meta, fetchImpl, now);
    parts.instagram = new Instagram(meta);
    parts.facebook = new Facebook(meta);
    signIns.push(new MetaSignIn(meta));
  }
  if (keys.google) {
    const { part, signIn } = google(keys.google, fetchImpl, now);
    parts.youtube_shorts = part;
    signIns.push(signIn);
  }
  const on = signIns.flatMap((s) => s.platforms);
  const buffer = keys.buffer && new BufferClient(fetchImpl, now);
  if (buffer) {
    on.push("tiktok");
    const its = new BufferNumbers(buffer);
    parts.tiktok = {
      ...parts.tiktok,
      ...bufferPosts(buffer, fetchImpl, now),
      account: (who) => buffer.account(who),
      // A key does not end by itself: it is only checked.
      renew: async (who) => {
        await buffer.account(who);
        return { secret: who.secret, endsAt: null };
      },
      find: its.find.bind(its),
      numbers: its.numbers.bind(its),
      numbersOfAll: its.numbersOfAll.bind(its),
    };
  }
  return {
    kind: "real",
    on,
    ...(buffer && { bufferChoices: buffer.choices.bind(buffer) }),
    parts,
    signIns,
  };
}
