import { FilmKeep, StorageFree } from "@media/schema";
import type { FastifyInstance } from "fastify";
import { RejectedError } from "../errors.js";
import type { SpaceService } from "../storage/space.js";
import { need } from "./errors.js";
import { uuidParam } from "./worker.js";

/** The storage page (V12-94): what takes the space, freeing it, keeping a film. */
export function registerStorageRoutes(
  app: FastifyInstance,
  deps: { space: SpaceService | undefined },
): void {
  const space = () => need(deps.space, "object storage");
  type ById = { Params: { id: string } };
  const opts = { preHandler: uuidParam };

  app.get("/api/storage", async () => space().overview());
  app.post("/api/storage/free", async (request) => {
    const body = StorageFree.safeParse(request.body);
    if (!body.success)
      throw new RejectedError("invalid request", body.error.issues);
    return space().free(body.data.videoIds, body.data.check);
  });
  app.get<ById>("/api/videos/:id/files", opts, async ({ params }) =>
    space().files(params.id),
  );
  app.put<ById>("/api/videos/:id/keep", opts, async ({ params, body }) => {
    const parsed = FilmKeep.safeParse(body);
    if (!parsed.success)
      throw new RejectedError("invalid request", parsed.error.issues);
    await space().keep(params.id, parsed.data.keep);
    return space().files(params.id);
  });
}
