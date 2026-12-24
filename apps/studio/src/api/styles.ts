import { ReferenceCreate } from "@media/schema";
import type { FastifyInstance } from "fastify";
import type { StyleService } from "../styles/service.js";
import { need, parse } from "./errors.js";
import { uuidParam } from "./worker.js";

/** STYLE.md from reference videos (PRD FR-CH-5): a channel's references, and the guides written from them. */
export function registerStyleRoutes(
  app: FastifyInstance,
  deps: { styles: StyleService | undefined },
): void {
  const styles = (): StyleService =>
    need(deps.styles, "the database and the job queue");
  type ById = { Params: { id: string } };
  const opts = { preHandler: uuidParam };

  app.get<ById>("/api/channels/:id/references", opts, async (request) =>
    styles().get(request.params.id),
  );
  app.post<ById>("/api/channels/:id/references", opts, async (request, reply) =>
    reply
      .code(201)
      .send(
        await styles().add(
          request.params.id,
          parse(ReferenceCreate, request.body, "invalid reference"),
        ),
      ),
  );
  app.delete<ById>("/api/references/:id", opts, async (request, reply) => {
    await styles().remove(request.params.id);
    return reply.code(204).send();
  });

  app.post<ById>("/api/channels/:id/style-runs", opts, async (request, reply) =>
    reply.code(202).send(await styles().start(request.params.id)),
  );
  app.post<ById>("/api/style-runs/:id/cancel", opts, async (request) =>
    styles().cancel(request.params.id),
  );
  app.post<ById>("/api/style-runs/:id/use", opts, async (request) =>
    styles().use(request.params.id),
  );
  app.post<ById>("/api/style-runs/:id/dismiss", opts, async (request) =>
    styles().dismiss(request.params.id),
  );
}
