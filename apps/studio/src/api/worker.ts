import { Id } from "@media/schema";
import type { FastifyInstance } from "fastify";
import {
  JobRejectedError,
  UnknownJobError,
  type JobService,
} from "../jobs/service.js";

export interface WorkerRouteOptions {
  jobs: JobService | undefined;
  /** TRD §4.2: claim long-polls for up to 30 s. */
  claimWaitMs?: number;
  claimPollMs?: number;
}

/** Worker ↔ Studio API (TRD §4.2). Auth: the bearer token, checked in auth.ts only (NFR-6). */
export function registerWorkerRoutes(
  root: FastifyInstance,
  options: WorkerRouteOptions,
): void {
  root.register(async (app) => workerRoutes(app, options));
}

async function workerRoutes(
  app: FastifyInstance,
  options: WorkerRouteOptions,
): Promise<void> {
  const { jobs, claimWaitMs = 30_000, claimPollMs = 1_000 } = options;
  type Params = { Params: { id: string } };

  app.setErrorHandler(async (error, request, reply) => {
    if (error instanceof UnknownJobError)
      return reply.code(404).send({ error: error.message });
    if (error instanceof JobRejectedError)
      return reply
        .code(422)
        .send({ error: error.message, issues: error.issues });
    const code = (error as { statusCode?: number }).statusCode;
    if (code && code >= 400 && code !== 500)
      return reply.code(code).send({ error: (error as Error).message });
    request.log.error(error);
    return reply.code(500).send({ error: "internal error" });
  });

  // Job ids are pg-boss UUIDs; anything else is an unknown job.
  app.addHook("preHandler", async (request) => {
    const { id } = request.params as { id?: string };
    if (id !== undefined && !Id.safeParse(id).success)
      throw new UnknownJobError(id);
  });

  const service = (): JobService => {
    if (!jobs)
      throw Object.assign(new Error("the job queue is not configured"), {
        statusCode: 503,
      });
    return jobs;
  };

  app.post("/api/worker/jobs/claim", async (request, reply) => {
    const abort = new AbortController();
    request.raw.once("close", () => abort.abort());
    const job = await service().claim({
      waitMs: claimWaitMs,
      pollMs: claimPollMs,
      signal: abort.signal,
    });
    return job ? reply.send({ job }) : reply.code(204).send();
  });

  app.post<Params>("/api/worker/jobs/:id/heartbeat", async (request, reply) => {
    const active = await service().heartbeat(request.params.id);
    return active
      ? { status: "ok" }
      : reply
          .code(409)
          .send({ error: "job is not active: stop working on it" });
  });

  app.post<Params>("/api/worker/jobs/:id/complete", async (request) =>
    service().complete(request.params.id, request.body),
  );

  app.post<Params>("/api/worker/jobs/:id/fail", async (request) =>
    service().fail(request.params.id, request.body),
  );
}
