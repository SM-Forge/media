import type { FastifyInstance } from "fastify";
import type { OnboardingService } from "../samples/service.js";
import { need } from "./errors.js";

/** The setup checklist and the sample workspace (FR-UI-7). Every route answers with the setup. */
export function registerOnboardingRoutes(
  app: FastifyInstance,
  deps: { onboarding: OnboardingService | undefined },
): void {
  const onboarding = (): OnboardingService =>
    need(deps.onboarding, "the database");
  app.get("/api/setup", async () => onboarding().setup());
  app.post("/api/sample", async (_request, reply) =>
    reply.code(201).send(await onboarding().addSample()),
  );
  app.delete("/api/sample", async () => onboarding().removeSample());
}
