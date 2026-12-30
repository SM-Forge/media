import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  PostingPlatform,
  type SignInAttempt,
  type SignInOptions,
} from "@media/schema";
import { ConflictError, NotFoundError } from "../errors.js";
import {
  CALL_MS,
  PlatformError,
  timed,
  type Platforms,
  type SignIn,
  type SignInChoice,
} from "./platform.js";

// The way to a company's window and back (FR-PO-1, ADR-M23). What comes back is
// a code that works once, so it is exchanged once, here, and what it gave is
// kept in memory until the owner has chosen. A restart forgets it: they sign in
// again. Nothing of it is written down or logged.

export const BACK_PATH = "/api/accounts/back";
const LIVES_MS = 15 * 60_000;
const MAX = 20;
/** A sign-in is some calls, one after the other. */
const FINISH_MS = 2 * CALL_MS;

interface Attempt {
  id: string;
  /** Null once it came back: the same address does nothing a second time. */
  back: string | null;
  verifier: string;
  signIn: SignIn | null;
  instagramOnly: boolean;
  until: number;
  state: SignInAttempt["state"];
  url: string | null;
  choices: SignInChoice[];
  options: SignInOptions;
}
/** What a connection takes: gone after it. */
export interface Taken {
  signIn: SignIn | null;
  choices: SignInChoice[];
  /** It was not used after all. */
  giveBack(): void;
}

const secret = () => randomBytes(32).toString("base64url");

export class SignIns {
  private readonly attempts = new Map<string, Attempt>();

  constructor(
    private readonly platforms: Platforms,
    /** Where the companies send the owner back to; the same as in their settings. */
    private readonly redirectUri: string,
    private readonly now: () => number = () => Date.now(),
  ) {}

  private keyVersion = 0;

  forgetKeys() {
    this.keyVersion++;
    for (const [id, a] of this.attempts)
      if (!a.signIn) this.attempts.delete(id);
  }

  async fromKey(key: string): Promise<SignInAttempt> {
    const version = this.keyVersion;
    const list = this.platforms.bufferChoices;
    if (!list) throw new ConflictError("Buffer is off.");
    const choices = await timed(
      "tiktok",
      { externalId: "", secret: "" },
      ({ signal }) => list(key, signal!),
      FINISH_MS,
    ).catch((error: unknown) => {
      const why = error instanceof PlatformError && error.problem;
      if (why === "sign_in")
        throw new ConflictError("Buffer refused this key. Paste a new key.");
      if (why === "refused" || why === "account_refused")
        throw new ConflictError(
          "Check that the key can read your account, posts, post metrics (insightsRead) and assets (assets:read).",
        );
      if (why === "limit")
        throw new ConflictError(
          "Buffer’s allowance is used up. Try again later.",
        );
      throw new ConflictError(
        "Could not check the key with Buffer. Try again later.",
      );
    });
    if (version !== this.keyVersion)
      throw new ConflictError("The key changed. Start again.");
    if (!choices.length)
      throw new ConflictError(
        "No available TikTok account. Connect or unlock TikTok in Buffer, then try again.",
      );
    const a: Attempt = {
      id: randomUUID(),
      back: null,
      verifier: "",
      signIn: null,
      instagramOnly: false,
      until: this.now() + LIVES_MS,
      state: "ready",
      url: null,
      choices,
      options: choices.map(({ name, pictureUrl }) => ({
        name,
        profiles: [
          {
            platform: "tiktok",
            name,
            picture: pictureUrl && isHttps(pictureUrl) ? pictureUrl : null,
          },
        ],
        missing: {},
      })),
    };
    this.attempts.set(a.id, a);
    this.tidy();
    // Drop the key even when nobody comes back. Capture only the id.
    this.expire(a.id);
    return this.told(a);
  }

  private expire(id: string) {
    setTimeout(() => this.attempts.delete(id), LIVES_MS).unref();
  }

  async begin(
    platform: PostingPlatform,
    instagramOnly: boolean,
  ): Promise<SignInAttempt> {
    const signIn = this.platforms.signIns.find((s) =>
      s.platforms.includes(platform),
    );
    if (!signIn)
      throw new ConflictError("This platform is not set up in the Studio yet.");
    this.tidy();
    const back = secret();
    const verifier = secret();
    const a: Attempt = {
      id: randomUUID(),
      back,
      verifier,
      signIn,
      instagramOnly: instagramOnly && signIn.platforms.includes("instagram"),
      until: this.now() + LIVES_MS,
      state: "waiting",
      url: signIn.url({
        state: back,
        redirectUri: this.redirectUri,
        challenge: createHash("sha256").update(verifier).digest("base64url"),
        instagramOnly,
      }),
      choices: [],
      options: [],
    };
    this.attempts.set(a.id, a);
    if (this.platforms.kind === "simulated") {
      // Nobody has to go anywhere: its window only sends back.
      const code = new URL(a.url!).searchParams.get("code")!;
      a.url = null;
      await this.finish(a, code);
    }
    return this.told(a);
  }

  get(id: string): SignInAttempt {
    return this.told(this.find(id));
  }

  /**
   * What the company sent the owner back with. False: nothing here waits for
   * it, because it is old, was used, or was never begun here.
   */
  async cameBack(answer: {
    state?: string | undefined;
    code?: string | undefined;
    error?: string | undefined;
  }): Promise<boolean> {
    this.tidy();
    const a = [...this.attempts.values()].find(
      (x) => x.back !== null && x.back === answer.state,
    );
    if (!a) return false;
    a.back = null;
    a.url = null;
    if (answer.code) await this.finish(a, answer.code);
    // Both companies say `access_denied` when the owner cancels.
    else a.state = answer.error === "access_denied" ? "cancelled" : "failed";
    return true;
  }

  take(id: string): Taken {
    const a = this.find(id);
    if (a.state !== "ready")
      throw new ConflictError("Sign-in failed. Try again.");
    this.attempts.delete(id);
    const version = this.keyVersion;
    return {
      signIn: a.signIn,
      choices: usable(a.choices),
      giveBack: () => {
        if ((a.signIn || version === this.keyVersion) && this.now() < a.until)
          this.attempts.set(id, a);
      },
    };
  }

  private async finish(a: Attempt, code: string): Promise<void> {
    const signIn = a.signIn;
    if (!signIn) return;
    a.back = null;
    try {
      a.choices = await timed(
        signIn.platforms[0]!,
        { externalId: "", secret: "" },
        ({ signal }) =>
          signIn.finish({
            code,
            redirectUri: this.redirectUri,
            verifier: a.verifier,
            instagramOnly: a.instagramOnly,
            signal: signal!,
          }),
        FINISH_MS,
      );
      if (a.instagramOnly)
        for (const c of a.choices) {
          delete c.accounts.facebook;
          c.missing.facebook = "not_allowed";
        }
      a.options = await Promise.all(usable(a.choices).map((c) => this.show(c)));
      a.state = "ready";
    } catch {
      a.state = "failed";
    }
  }

  /** The code is used up: a profile that cannot be read now must not cost the sign-in. */
  private async show(c: SignInChoice): Promise<SignInOptions[number]> {
    const profiles = await Promise.all(
      PostingPlatform.options
        .filter((p) => c.accounts[p])
        .map(async (platform) => {
          const its = c.accounts[platform]!;
          const profile = await timed(platform, its, (who) =>
            this.platforms.parts[platform].account(who),
          ).catch(() => undefined);
          const url = profile?.pictureUrl;
          return {
            platform,
            name: profile?.name ?? its.name,
            picture: !url
              ? null
              : this.platforms.kind === "simulated"
                ? "simulated"
                : isHttps(url)
                  ? url
                  : null,
          };
        }),
    );
    return { name: c.name, profiles, missing: c.missing };
  }

  private told(a: Attempt): SignInAttempt {
    return {
      id: a.id,
      state: a.state,
      url: a.url,
      backHere: isLocal(new URL(this.redirectUri).hostname),
      options: a.options,
      without: a.choices
        .filter((c) => Object.keys(c.accounts).length === 0)
        .map(({ name, missing }) => ({ name, missing })),
    };
  }

  private find(id: string): Attempt {
    this.tidy();
    const a = this.attempts.get(id);
    if (!a) throw new NotFoundError("This sign-in is over. Sign in again.");
    return a;
  }

  private tidy(): void {
    for (const [id, a] of this.attempts)
      if (a.until <= this.now() || this.attempts.size > MAX)
        this.attempts.delete(id);
  }
}

const usable = (choices: SignInChoice[]) =>
  choices.filter((c) => Object.keys(c.accounts).length > 0);
const isHttps = (url: string) =>
  URL.canParse(url) && new URL(url).protocol === "https:";
export const isLocal = (hostname: string) =>
  ["localhost", "127.0.0.1"].includes(hostname);
