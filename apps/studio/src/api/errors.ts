import type { FastifyInstance } from "fastify";
import { ConflictError, NotFoundError, RejectedError } from "../errors.js";

/** One error mapping for every route: 404 / 409 / 422 from the domain, the status Fastify set, else 500. */
export function registerErrorHandler(app: FastifyInstance): void {
  app.setErrorHandler(async (error, request, reply) => {
    if (error instanceof NotFoundError)
      return reply.code(404).send({ error: error.message });
    if (error instanceof ConflictError)
      return reply.code(409).send({ error: error.message });
    if (error instanceof RejectedError)
      return reply
        .code(422)
        .send({ error: error.message, issues: error.issues });
    const code = (error as { statusCode?: number }).statusCode;
    if (code && code >= 400 && code < 500)
      return reply.code(code).send({ error: (error as Error).message });
    if (code === 503)
      return reply.code(503).send({ error: (error as Error).message });
    request.log.error(error);
    return reply.code(500).send({ error: "internal error" });
  });
}

/** Thrown when a route needs a dependency this Studio runs without (no database, no storage). */
export function unavailable(what: string): Error {
  return Object.assign(new Error(`${what} is not configured`), {
    statusCode: 503,
  });
}

/** The dependency, or a 503 when this Studio runs without it. */
export function need<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw unavailable(what);
  return value;
}

/** The value, checked; one that does not fit answers 422 with what is wrong. */
export function parse<T>(
  schema: {
    safeParse(
      v: unknown,
    ):
      | { success: true; data: T }
      | { success: false; error: { issues: unknown } };
  },
  value: unknown,
  what: string,
): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new RejectedError(what, parsed.error.issues);
  return parsed.data;
}
