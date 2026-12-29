import type { AiLimitService } from "../ai-limits/service.js";
import {
  AI_LIMITS_HEADER,
  CLAUDE_PROBE_HEADER,
  AssetCreateRequest,
  AWAKE_UNTIL_HEADER,
  ClaimRequest,
  hasLogin,
  HeartbeatRequest,
  Id,
  Lane,
  UploadNews,
} from "@media/schema";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { NotFoundError, RejectedError } from "../errors.js";
import type { JobService } from "../jobs/service.js";
import type { AssetService } from "../storage/assets.js";
import type { Sending } from "../posting/sending.js";
import { need, parse } from "./errors.js";

export interface WorkerRouteOptions {
  limits?: AiLimitService | undefined;
  jobs: JobService | undefined;
  assets: AssetService | undefined;
  /** Films and covers a platform wants as bytes (ADR-M20); absent: none ever waits. */
  sending?: Sending | undefined;
  /** Until when a worker keeps its Mac awake with no job to do (FR-PL-12). */
  awakeUntil?: (() => Promise<Date | undefined>) | undefined;
  /** TRD §4.2: claim long-polls for up to 30 s. */
  claimWaitMs?: number | undefined;
  claimPollMs?: number | undefined;
}

type Params = { Params: { id: string } };

/** Path ids are UUIDs; anything else names nothing. */
export async function uuidParam(request: { params: unknown }): Promise<void> {
  const { id } = request.params as { id?: string };
  if (id !== undefined && !Id.safeParse(id).success)
    throw new NotFoundError(`unknown id ${id}`);
}

/** Worker ↔ Studio API (TRD §4.2). Auth: the bearer token, checked in auth.ts only (NFR-6). */
export function registerWorkerRoutes(
  app: FastifyInstance,
  options: WorkerRouteOptions,
): void {
  const { claimWaitMs = 30_000, claimPollMs = 1_000 } = options;
  const jobs = (): JobService => need(options.jobs, "the job queue");
  const assets = (): AssetService => need(options.assets, "object storage");
  const opts = { preHandler: uuidParam };

  const claim = async (
    request: FastifyRequest,
    reply: FastifyReply,
    lane?: Lane,
  ) => {
    const abort = new AbortController();
    // The response closes when the worker hangs up (or once we answered): stop polling then.
    reply.raw.once("close", () => abort.abort());
    const { worker, limits } = ClaimRequest.parse(request.body);
    // Each AI's limits come from a worker that has its login (POC-7).
    const claude = hasLogin(worker, "claude-cli");
    const codex = hasLogin(worker, "codex-cli");
    const monitor = claude || codex ? options.limits : undefined;
    if (limits)
      void monitor
        ?.report({
          checkedAt: limits.checkedAt,
          "claude-cli": claude ? limits["claude-cli"] : undefined,
          "codex-cli": codex ? limits["codex-cli"] : undefined,
        })
        .catch(() => undefined);
    const job = await jobs().claim({
      waitMs: claimWaitMs,
      pollMs: claimPollMs,
      signal: abort.signal,
      worker,
      lane,
    });
    // A header, as a claim with no job has no body; an older worker reads neither.
    // A job was maybe handed out: whatever goes wrong here must not lose it.
    const awake = await options.awakeUntil?.().catch(() => undefined);
    // Only Codex is asked for a reading; the probe is Claude's one question.
    if (codex && monitor?.wanted()) reply.header(AI_LIMITS_HEADER, "1");
    if (!job && claude && (await monitor?.takeProbe().catch(() => false)))
      reply.header(CLAUDE_PROBE_HEADER, "1");
    if (awake) reply.header(AWAKE_UNTIL_HEADER, awake.toISOString());
    return job
      ? reply.send({ job, reportsAttempt: true })
      : reply.code(204).send();
  };
  app.post("/api/worker/jobs/claim", (request, reply) => claim(request, reply));
  // An address of its own: a Studio from before the lanes answers 404 and hands
  // out nothing, where it would ignore a field and give a job of any kind.
  app.post<{ Params: { lane: string } }>(
    "/api/worker/lanes/:lane/claim",
    (request, reply) => {
      const lane = Lane.safeParse(request.params.lane).data;
      if (!lane) throw new NotFoundError("unknown lane");
      return claim(request, reply, lane);
    },
  );

  app.post<Params>(
    "/api/worker/jobs/:id/heartbeat",
    opts,
    async (request, reply) => {
      const { progress, attempt } = HeartbeatRequest.parse(request.body);
      const active = await jobs().heartbeat(
        request.params.id,
        progress,
        attempt,
      );
      return active
        ? { status: "ok" }
        : reply
            .code(409)
            .send({ error: "job is not active: stop working on it" });
    },
  );

  app.post<Params>("/api/worker/jobs/:id/complete", opts, async (request) =>
    jobs().complete(request.params.id, request.body),
  );

  app.post<Params>("/api/worker/jobs/:id/fail", opts, async (request) =>
    jobs().fail(request.params.id, request.body),
  );

  // The worker uploads its outputs straight to storage with a presigned PUT; it never holds storage credentials.
  app.post("/api/worker/assets", async (request) => {
    const body = AssetCreateRequest.safeParse(request.body);
    if (!body.success)
      throw new RejectedError("invalid asset", body.error.issues);
    if (!body.data.jobId)
      throw new RejectedError("a worker asset needs its jobId");
    const owner = await jobs().owner(body.data.jobId);
    return assets().create(body.data, owner);
  });

  app.post("/api/worker/uploads/claim", async (_request, reply) => {
    const upload = await options.sending?.upload();
    return upload ? reply.send(upload) : reply.code(204).send();
  });
  app.post<Params>("/api/worker/uploads/:id", opts, async (request, reply) => {
    const news = parse(UploadNews, request.body, "invalid upload news");
    return (await options.sending?.uploadNews(request.params.id, news))
      ? { status: "ok" }
      : reply.code(409).send({ error: "nobody wants this upload any more" });
  });

  app.get<Params>("/api/worker/assets/:id/url", opts, async (request) =>
    assets().downloadUrl(request.params.id),
  );
}
