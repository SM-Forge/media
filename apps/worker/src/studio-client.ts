import {
  AI_LIMITS_HEADER,
  CLAUDE_PROBE_HEADER,
  type AiReading,
  LIMIT_INTERVAL,
  type AiLimits,
  AssetCreateResponse,
  AssetUrlResponse,
  AWAKE_UNTIL_HEADER,
  ClaimResponse,
  UploadClaim,
  type ClaimedJob,
  type AssetCreateRequest,
  type CompleteRequest,
  type FailRequest,
  type JobProgress,
  type Lane,
  type UploadNews,
  type WorkerInfo,
  type WorkerLogins,
} from "@media/schema";

export class StudioError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "StudioError";
  }
}

/** The Studio is from before the lanes: it handed out nothing. */
export class NoLanesError extends Error {
  constructor() {
    super("this Studio has no lanes");
    this.name = "NoLanesError";
  }
}

type Fetch = typeof fetch;

/** The worker side of the Worker ↔ Studio API (TRD §4.2). */
export class StudioClient {
  private pending: AiLimits | undefined;
  private nextRead = 0;
  private reportsAttempt = false;

  constructor(
    private readonly baseUrl: string,
    private readonly token: string,
    private readonly fetchImpl: Fetch = fetch,
    /** Told with every answer to a claim until when to keep the Mac awake; null: no need, or an older Studio. */
    private readonly awakeUntil: (instant: string | null) => void = () =>
      undefined,
    private readonly readCodex?: () => Promise<AiReading | null>,
    private readonly probeClaude?: () => Promise<void>,
    /** Which AIs it has the login of, said with every claim. */
    private readonly logins?: () => WorkerLogins,
  ) {}

  /** Reports are sparse. A pending observation from one CLI survives the other. */
  reportClaude(reading: AiReading | null) {
    this.pending = {
      ...this.pending,
      checkedAt: Date.now(),
      "claude-cli": reading,
    };
  }

  private requestLimits(headers: Headers): void {
    if (headers.get(CLAUDE_PROBE_HEADER) === "1")
      void this.probeClaude?.().catch(() => undefined);
    if (
      headers.get(AI_LIMITS_HEADER) !== "1" ||
      !this.readCodex ||
      Date.now() < this.nextRead
    )
      return;
    this.nextRead = Date.now() + LIMIT_INTERVAL;
    void this.readCodex()
      .catch(() => null)
      .then((reading) => {
        this.pending = {
          ...this.pending,
          checkedAt: Date.now(),
          "codex-cli": reading,
        };
      });
  }

  private async post(
    path: string,
    body: unknown,
    signal?: AbortSignal,
  ): Promise<Response> {
    return this.fetchImpl(`${this.baseUrl}${path}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${this.token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(body ?? {}),
      signal: signal ?? null,
    });
  }

  private async ok(response: Response, what: string): Promise<unknown> {
    if (!response.ok) {
      const text = await response.text().catch(() => "");
      throw new StudioError(
        response.status,
        `${what}: HTTP ${response.status} ${text.slice(0, 500)}`,
      );
    }
    return response.status === 204 ? undefined : response.json();
  }

  /**
   * Long-polls for a job of one lane, or of any kind (up to 30 s on the Studio
   * side); undefined when there is none.
   */
  async claim(
    signal?: AbortSignal,
    worker?: WorkerInfo,
    lane?: Lane,
  ): Promise<ClaimedJob | undefined> {
    const limits = this.pending;
    const response = await this.post(
      lane ? `/api/worker/lanes/${lane}/claim` : "/api/worker/jobs/claim",
      {
        worker:
          worker && this.logins ? { ...worker, logins: this.logins() } : worker,
        limits,
      },
      signal,
    );
    if (lane && response.status === 404) throw new NoLanesError();
    const body = await this.ok(response, "claim");
    if (this.pending === limits) this.pending = undefined;
    this.requestLimits(response.headers);
    this.awakeUntil(response.headers.get(AWAKE_UNTIL_HEADER));
    if (!body) return undefined;
    const { job, reportsAttempt } = ClaimResponse.parse(body);
    this.reportsAttempt = reportsAttempt === true;
    return job;
  }

  /** The attempt, for a Studio that said at the claim that it takes one. */
  private of(attempt: number | undefined): { attempt?: number } {
    return this.reportsAttempt && attempt !== undefined ? { attempt } : {};
  }

  /** False when the Studio says the job is no longer ours (409): stop working on it. */
  async heartbeat(
    jobId: string,
    progress?: JobProgress,
    attempt?: number,
  ): Promise<boolean> {
    const response = await this.post(`/api/worker/jobs/${jobId}/heartbeat`, {
      progress,
      ...this.of(attempt),
    });
    if (response.status === 409) return false;
    await this.ok(response, "heartbeat");
    return true;
  }

  async complete(
    jobId: string,
    body: CompleteRequest,
    attempt?: number,
  ): Promise<unknown> {
    return this.ok(
      await this.post(`/api/worker/jobs/${jobId}/complete`, {
        ...body,
        ...this.of(attempt),
      }),
      "complete",
    );
  }

  async fail(
    jobId: string,
    body: FailRequest,
    attempt?: number,
  ): Promise<unknown> {
    return this.ok(
      await this.post(`/api/worker/jobs/${jobId}/fail`, {
        ...body,
        ...this.of(attempt),
      }),
      "fail",
    );
  }

  /** Registers an output and returns where to PUT it; the worker never holds storage credentials. */
  async createAsset(request: AssetCreateRequest): Promise<AssetCreateResponse> {
    return AssetCreateResponse.parse(
      await this.ok(
        await this.post("/api/worker/assets", request),
        "create asset",
      ),
    );
  }

  /** A short-lived download URL for an asset of the job's video (TRD §4.2). */
  async assetUrl(assetId: string): Promise<string> {
    const response = await this.fetchImpl(
      `${this.baseUrl}/api/worker/assets/${encodeURIComponent(assetId)}/url`,
      { headers: { authorization: `Bearer ${this.token}` } },
    );
    return AssetUrlResponse.parse(await this.ok(response, "asset url")).url;
  }

  /**
   * A file a platform waits for (ADR-M20); undefined when there is none, null
   * for a Studio from before the uploads.
   */
  async claimUpload(
    signal?: AbortSignal,
  ): Promise<UploadClaim | null | undefined> {
    const response = await this.post("/api/worker/uploads/claim", {}, signal);
    if (response.status === 404) return null;
    const body = await this.ok(response, "claim upload");
    return body ? UploadClaim.parse(body) : undefined;
  }

  /** False: nobody wants it any more. */
  async uploadNews(id: string, state: UploadNews["state"]): Promise<boolean> {
    const response = await this.post(`/api/worker/uploads/${id}`, { state });
    if (response.status === 409) return false;
    await this.ok(response, "upload news");
    return true;
  }

  async upload(
    url: string,
    body: Uint8Array<ArrayBuffer>,
    mime: string,
  ): Promise<void> {
    const response = await this.fetchImpl(url, {
      method: "PUT",
      body,
      headers: { "content-type": mime },
    });
    if (!response.ok)
      throw new StudioError(response.status, `upload: HTTP ${response.status}`);
  }

  /** The bytes behind a short-lived download URL (the owner's voice samples, V1-27b). */
  async download(url: string): Promise<Uint8Array<ArrayBuffer>> {
    const response = await this.fetchImpl(url);
    if (!response.ok)
      throw new StudioError(
        response.status,
        `download: HTTP ${response.status}`,
      );
    return new Uint8Array(await response.arrayBuffer());
  }
}
