import {
  AutopilotChange,
  AutopilotForAllChange,
  DecisionQuery,
} from "@media/schema";
import type { FastifyInstance } from "fastify";
import { listDecisions } from "../autopilot/log.js";
import { AutopilotService } from "../autopilot/service.js";
import type { Db } from "../db/client.js";
import { need, parse } from "./errors.js";
import { uuidParam } from "./worker.js";

/** The Autopilot's settings and its log (FR-AP-1 to FR-AP-4). Every change answers with the whole. */
export function registerAutopilotRoutes(
  app: FastifyInstance,
  database: Db | undefined,
): void {
  const db = () => need(database, "the database");
  const service = () => new AutopilotService(db());
  app.get("/api/autopilot", () => service().overview());
  app.put("/api/autopilot", (request) =>
    service().changeForAll(
      parse(
        AutopilotForAllChange,
        request.body,
        "invalid settings for all channels",
      ),
    ),
  );
  app.put<{ Params: { id: string } }>(
    "/api/channels/:id/autopilot",
    { preHandler: uuidParam },
    (request) =>
      service().change(
        request.params.id,
        parse(AutopilotChange, request.body, "invalid Autopilot settings"),
      ),
  );
  app.get("/api/autopilot/log", (request) =>
    listDecisions(db(), parse(DecisionQuery, request.query, "invalid query")),
  );
}
