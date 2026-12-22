import { createHash, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

/**
 * The single place where authentication lives (NFR-6, PRD C-ACCESS).
 * - `/api/worker/**`: the worker's bearer token (TRD §4.2).
 * - every other `/api/**` route: the owner hook. v1 has no login: access is
 *   private (localhost, then Netbird), so it lets everything through.
 * Never add auth checks anywhere else.
 */
export type AuthHook = (
  request: FastifyRequest,
  reply: FastifyReply,
) => Promise<void>;

export const allowAll: AuthHook = async () => {};

export interface AuthOptions {
  /** Owner access to the Studio API. */
  owner?: AuthHook;
  /** WORKER_TOKEN; when unset, every worker call is refused. */
  workerToken?: string | undefined;
}

const digest = (value: string) => createHash("sha256").update(value).digest();

/** Bearer-token check in constant time. */
export function bearerTokenHook(token: string | undefined): AuthHook {
  const expected = token ? digest(token) : undefined;
  return async (request, reply) => {
    const header = request.headers.authorization ?? "";
    const presented = header.startsWith("Bearer ") ? header.slice(7) : "";
    if (
      !expected ||
      !presented ||
      !timingSafeEqual(digest(presented), expected)
    ) {
      await reply.code(401).send({ error: "unauthorized" });
    }
  };
}

const under = (path: string, prefix: string) =>
  path === prefix || path.startsWith(`${prefix}/`);

/** Every /api/** route passes through here; /health, /ready and /metrics stay open. */
export function registerAuth(
  app: FastifyInstance,
  options: AuthOptions = {},
): void {
  const owner = options.owner ?? allowAll;
  const worker = bearerTokenHook(options.workerToken);
  app.addHook("onRequest", async (request, reply) => {
    const path = request.url.split("?")[0] ?? "";
    if (under(path, "/api/worker")) await worker(request, reply);
    else if (under(path, "/api")) await owner(request, reply);
  });
}
