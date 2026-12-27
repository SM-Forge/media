import { AccountAction, SignInRequest } from "@media/schema";
import type { FastifyInstance } from "fastify";
import type { Connections } from "../posting/connections.js";
import { need, parse } from "./errors.js";
import { uuidParam } from "./worker.js";

export function registerAccounts(
  app: FastifyInstance,
  service: Connections | undefined,
) {
  const path = "/api/channels/:id/accounts";
  type Route = { Params: { id: string } };
  app.post("/api/accounts/options", async (req) => {
    const input = parse(SignInRequest, req.body, "Invalid sign-in.");
    return need(service, "database").options(
      input.platform,
      input.instagramOnly,
    );
  });
  app.get<Route>(path, { preHandler: uuidParam }, (req) =>
    need(service, "database").list(req.params.id),
  );
  app.post<Route>(path, { preHandler: uuidParam }, (req) =>
    need(service, "database").change(
      req.params.id,
      parse(AccountAction, req.body, "Invalid account change."),
    ),
  );
}
