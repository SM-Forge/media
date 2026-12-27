import { PostingChange } from "@media/schema";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { PostingService } from "../posting/service.js";
import { need, parse } from "./errors.js";
import { uuidParam } from "./worker.js";

const Change = z.union([
  z.strictObject({ stopped: z.boolean() }),
  /** The owner has read that the Studio was away. */
  z.strictObject({ seen: z.literal(true) }),
  z.strictObject({ tryNow: z.literal(true) }),
]);

/** When the channels post, a channel's pause and the Stop for all (FR-PO-3 to FR-PO-5). Every change answers with the whole. */
export function registerPostingRoutes(
  app: FastifyInstance,
  service: PostingService | undefined,
): void {
  const posting = () => need(service, "the database");
  app.get("/api/posting", () => posting().overview());
  app.put("/api/posting", (request) => {
    const change = parse(Change, request.body, "invalid change");
    if ("stopped" in change) return posting().stop(change.stopped);
    return "seen" in change ? posting().back() : posting().tryNow();
  });
  app.put<{ Params: { id: string } }>(
    "/api/channels/:id/posting",
    { preHandler: uuidParam },
    (request) =>
      posting().change(
        request.params.id,
        parse(PostingChange, request.body, "invalid posting settings"),
      ),
  );
}
