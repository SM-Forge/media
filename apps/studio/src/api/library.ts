import {
  LibraryItemInput,
  LibraryQuery,
  LibraryResolveQuery,
} from "@media/schema";
import type { FastifyInstance } from "fastify";
import { RejectedError } from "../errors.js";
import type { LibraryService } from "../library/service.js";
import { need } from "./errors.js";
import { uuidParam } from "./worker.js";

function parse<T>(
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

/** Libraries (PRD FR-LIB-1…4). Items never change: a new version is a new item. */
export function registerLibraryRoutes(
  app: FastifyInstance,
  deps: { library: LibraryService | undefined },
): void {
  const library = (): LibraryService => need(deps.library, "the database");

  app.get("/api/library", async (request) =>
    library().list(parse(LibraryQuery, request.query, "invalid query")),
  );
  app.get("/api/library/resolved", async (request) =>
    library().resolved(parse(LibraryQuery, request.query, "invalid query")),
  );
  app.get("/api/library/resolve", async (request) => {
    const q = parse(LibraryResolveQuery, request.query, "invalid query");
    return library().resolve(q.channelId, q.kind, q.key, q.version);
  });
  app.post("/api/library", async (request, reply) =>
    reply
      .code(201)
      .send(
        await library().create(
          parse(LibraryItemInput, request.body, "invalid library item"),
        ),
      ),
  );
  app.delete<{ Params: { id: string } }>(
    "/api/library/:id",
    { preHandler: uuidParam },
    async (request, reply) => {
      await library().remove(request.params.id);
      return reply.code(204).send();
    },
  );
}
