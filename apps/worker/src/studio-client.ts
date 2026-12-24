import {
  AssetCreateResponse,
  AssetUrlResponse,
  ClaimedJob,
  type AssetCreateRequest,
  type CompleteRequest,
  type FailRequest,
  type JobProgress,
  type WorkerInfo,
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

type Fetch = typeof fetch;

/** The worker side of the Worker ↔ Studio API (TRD §4.2). */
export class StudioClient {
  constructor(
    private readonly baseUrl: string,
    private readonly token: string,
    private readonly fetchImpl: Fetch = fetch,
  ) {}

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

  /** Long-polls for a job (up to 30 s on the Studio side); undefined when there is none. */
  async claim(
    signal?: AbortSignal,
    worker?: WorkerInfo,
  ): Promise<ClaimedJob | undefined> {
    const body = (await this.ok(
      await this.post("/api/worker/jobs/claim", { worker }, signal),
      "claim",
    )) as { job: unknown } | undefined;
    return body ? ClaimedJob.parse(body.job) : undefined;
  }

  /** False when the Studio says the job is no longer ours (409): stop working on it. */
  async heartbeat(jobId: string, progress?: JobProgress): Promise<boolean> {
    const response = await this.post(`/api/worker/jobs/${jobId}/heartbeat`, {
      progress,
    });
    if (response.status === 409) return false;
    await this.ok(response, "heartbeat");
    return true;
  }

  async complete(jobId: string, body: CompleteRequest): Promise<unknown> {
    return this.ok(
      await this.post(`/api/worker/jobs/${jobId}/complete`, body),
      "complete",
    );
  }

  async fail(jobId: string, body: FailRequest): Promise<unknown> {
    return this.ok(
      await this.post(`/api/worker/jobs/${jobId}/fail`, body),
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
