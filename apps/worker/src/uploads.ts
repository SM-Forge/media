import { setTimeout as sleep } from "node:timers/promises";
import type { UploadClaim, UploadNews } from "@media/schema";
import type { Log } from "./log.js";
import { StudioError } from "./studio-client.js";

// Films and covers for a platform that wants their bytes (PRD FR-PO-6, TC-6,
// ADR-M20). Beside the lanes: a post must not wait for a render. The worker
// knows an address and a file, nothing of the account.

interface Studio {
  /** Null: a Studio from before the uploads. */
  claimUpload(signal: AbortSignal): Promise<UploadClaim | null | undefined>;
  uploadNews(id: string, state: UploadNews["state"]): Promise<boolean>;
}

const TIMES = {
  pollMs: 20_000,
  /** An older Studio learns it with its next release. */
  olderMs: 10 * 60_000,
  newsMs: 30_000,
};
/** Cut this often without one byte more, the Studio is told, and hands it out again later. */
const CUTS = 4;

/** Nobody wants this file any more. */
class Unwanted extends Error {}

/** Only a number leaves here: an address is a secret, and an error can carry it. */
const reasonOf = (error: unknown) =>
  error instanceof StudioError ? `HTTP ${error.status}` : "no answer";

export class Uploads {
  constructor(
    private readonly studio: Studio,
    private readonly log: Log,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly times = TIMES,
  ) {}

  /** Until the worker stops. */
  async run(signal: AbortSignal): Promise<void> {
    const { pollMs, olderMs } = this.times;
    while (!signal.aborted) {
      const wait = await this.next(signal).catch((error: unknown) => {
        if (!signal.aborted)
          this.log("warn", "no upload claimed", { reason: reasonOf(error) });
        return pollMs;
      });
      await sleep(wait === "older" ? olderMs : wait, undefined, {
        signal,
      }).catch(() => undefined);
    }
  }

  private async next(signal: AbortSignal): Promise<number | "older"> {
    const claim = await this.studio.claimUpload(signal);
    if (claim === null) return "older";
    if (!claim) return this.times.pollMs;
    const { id } = claim;
    const stop = new AbortController();
    const both = AbortSignal.any([signal, stop.signal]);
    const news = setInterval(() => {
      // Without an answer it goes on: the Studio may only be restarting.
      void this.studio
        .uploadNews(id, "sending")
        .then((wanted) => {
          if (!wanted) stop.abort(new Unwanted());
        })
        .catch(() => undefined);
    }, this.times.newsMs);
    try {
      await this.send(claim, both);
      await this.studio.uploadNews(id, "sent");
      this.log("info", "upload sent", { upload: id });
    } catch (error) {
      if (stop.signal.aborted) {
        this.log("info", "upload not wanted any more", { upload: id });
      } else if (!signal.aborted) {
        this.log("warn", "upload failed", {
          upload: id,
          reason: reasonOf(error),
        });
        await this.studio.uploadNews(id, "failed");
      }
    } finally {
      clearInterval(news);
    }
    return 0;
  }

  /** Goes on where the platform has got to, as often as something more arrives. */
  private async send(file: UploadClaim, signal: AbortSignal): Promise<void> {
    let cuts = 0;
    let last = 0;
    for (;;) {
      const from = await this.there(file, signal);
      if (from === "all") return;
      if (from > last) cuts = 0;
      last = from;
      try {
        if (await this.sendFrom(file, from, signal)) return;
      } catch (error) {
        signal.throwIfAborted();
        // It said no: the same bytes again change nothing.
        if (error instanceof StudioError && error.status < 500) throw error;
        cuts += 1;
        if (cuts >= CUTS) throw error;
        continue;
      }
      cuts += 1;
      if (cuts >= CUTS)
        throw new StudioError(308, "upload: it stays unfinished");
    }
  }

  /** How many bytes the platform has. */
  private async there(
    { to, bytes }: UploadClaim,
    signal: AbortSignal,
  ): Promise<number | "all"> {
    const response = await this.fetchImpl(to, {
      method: "PUT",
      headers: { "content-range": `bytes */${bytes}` },
      redirect: "manual",
      signal,
    });
    await response.body?.cancel();
    if (response.ok) return "all";
    if (response.status !== 308) throw this.refused(response);
    return this.after(response);
  }

  private async sendFrom(
    { from, to, bytes, mime }: UploadClaim,
    start: number,
    signal: AbortSignal,
  ): Promise<boolean> {
    const file = await this.fetchImpl(from, {
      headers: start > 0 ? { range: `bytes=${start}-` } : {},
      signal,
    });
    // A store without ranges would send the start of the film again.
    if (!file.body || file.status !== (start > 0 ? 206 : 200)) {
      await file.body?.cancel();
      throw new StudioError(file.status, "upload: the file is not there");
    }
    const response = await this.fetchImpl(to, {
      method: "PUT",
      headers: {
        "content-type": mime,
        "content-length": String(bytes - start),
        "content-range": `bytes ${start}-${bytes - 1}/${bytes}`,
      },
      body: file.body,
      // A stream is sent as it is read; Node asks for this to be said.
      duplex: "half",
      redirect: "manual",
      signal,
    } as RequestInit);
    await response.body?.cancel();
    if (response.ok) return true;
    if (response.status === 308) return false;
    throw this.refused(response);
  }

  /** `Range: bytes=0-41`: 42 bytes are there. */
  private after(response: Response): number {
    const last = /-(\d+)$/.exec(response.headers.get("range") ?? "")?.[1];
    return last === undefined ? 0 : Number(last) + 1;
  }

  private refused(response: Response): StudioError {
    return new StudioError(response.status, "upload refused");
  }
}
