import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

/**
 * The single place where authentication will live (NFR-6, PRD C-ACCESS).
 * v1 has no login: access is private (localhost, then Netbird), so the hook
 * lets everything through. Never add auth checks anywhere else.
 */
export type AuthHook = (
  request: FastifyRequest,
  reply: FastifyReply,
) => Promise<void>;

export const allowAll: AuthHook = async () => {};

/** Every /api/** route except /health passes through the hook. */
export function registerAuth(
  app: FastifyInstance,
  hook: AuthHook = allowAll,
): void {
  app.addHook("onRequest", async (request, reply) => {
    const path = request.url.split("?")[0] ?? "";
    if (path === "/api" || path.startsWith("/api/")) await hook(request, reply);
  });
}
