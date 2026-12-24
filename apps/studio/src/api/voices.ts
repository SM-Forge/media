import {
  VoiceAssign,
  VoiceCreate,
  VoiceRename,
  VoiceSampleCreate,
  VoiceTakeCreate,
  VoiceVersionCreate,
} from "@media/schema";
import type { FastifyInstance } from "fastify";
import type { SampleService } from "../voices/samples.js";
import type { VoiceService } from "../voices/service.js";
import { need, parse } from "./errors.js";
import { uuidParam } from "./worker.js";

/** The Voice Lab (PRD FR-VO-6 to FR-VO-8): samples, named voices, the voice of a channel, test takes. */
export function registerVoiceRoutes(
  app: FastifyInstance,
  deps: {
    voices: VoiceService | undefined;
    samples: SampleService | undefined;
  },
): void {
  const voices = (): VoiceService =>
    need(deps.voices, "the database and the job queue");
  type ById = { Params: { id: string } };
  const opts = { preHandler: uuidParam };

  const samples = (): SampleService => need(deps.samples, "the database");
  app.get("/api/voice-samples", async () => samples().list());
  app.post("/api/voice-samples", async (request, reply) =>
    reply
      .code(201)
      .send(
        await samples().add(
          parse(VoiceSampleCreate, request.body, "invalid sample"),
        ),
      ),
  );
  app.delete<ById>("/api/voice-samples/:id", opts, async (request, reply) => {
    await samples().remove(request.params.id);
    return reply.code(204).send();
  });

  app.get("/api/voices", async () => voices().list());
  app.post("/api/voices", async (request, reply) =>
    reply
      .code(201)
      .send(
        await voices().create(
          parse(VoiceCreate, request.body, "invalid voice"),
        ),
      ),
  );
  app.post<ById>("/api/voices/:id/versions", opts, async (request, reply) =>
    reply
      .code(201)
      .send(
        await voices().addVersion(
          request.params.id,
          parse(VoiceVersionCreate, request.body, "invalid voice").voice,
        ),
      ),
  );
  app.patch<ById>("/api/voices/:id", opts, async (request) =>
    voices().rename(
      request.params.id,
      parse(VoiceRename, request.body, "invalid name").name,
    ),
  );
  app.delete<ById>("/api/voices/:id", opts, async (request, reply) => {
    await voices().remove(request.params.id);
    return reply.code(204).send();
  });
  app.put<ById>("/api/channels/:id/voice", opts, async (request) =>
    voices().assign(
      request.params.id,
      parse(VoiceAssign, request.body, "invalid voice version").versionId,
    ),
  );

  app.get("/api/voice-takes", async () => voices().takes());
  app.post("/api/voice-takes", async (request, reply) =>
    reply
      .code(202)
      .send(
        await voices().startTake(
          parse(VoiceTakeCreate, request.body, "invalid test take"),
        ),
      ),
  );
  app.delete<ById>("/api/voice-takes/:id", opts, async (request, reply) => {
    await voices().removeTake(request.params.id);
    return reply.code(204).send();
  });
}
