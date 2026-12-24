import {
  BlindTestCreate,
  BlindVoteCreate,
  VoiceAssign,
  VoiceCreate,
  VoiceRename,
  VoiceSampleCreate,
  VoiceTakeCreate,
  VoiceVersionCreate,
} from "@media/schema";
import type { FastifyInstance } from "fastify";
import type { BlindTestService } from "../voices/blind-tests.js";
import type { SampleService } from "../voices/samples.js";
import type { VoiceService } from "../voices/service.js";
import { need, parse } from "./errors.js";
import { uuidParam } from "./worker.js";

/** The Voice Lab (PRD FR-VO-6 to FR-VO-9): samples, named voices, the voice of a channel, test takes, blind tests. */
export function registerVoiceRoutes(
  app: FastifyInstance,
  deps: {
    voices: VoiceService | undefined;
    samples: SampleService | undefined;
    blindTests: BlindTestService | undefined;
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

  const tests = (): BlindTestService =>
    need(deps.blindTests, "the database and the job queue");
  app.get("/api/blind-tests", async () => tests().list());
  app.get<ById>("/api/blind-tests/:id", opts, async (request) =>
    tests().get(request.params.id),
  );
  app.post("/api/blind-tests", async (request, reply) =>
    reply
      .code(202)
      .send(
        await tests().create(
          parse(BlindTestCreate, request.body, "invalid blind test"),
        ),
      ),
  );
  app.post<ById>("/api/blind-tests/:id/votes", opts, async (request) =>
    tests().vote(
      request.params.id,
      parse(BlindVoteCreate, request.body, "invalid vote"),
    ),
  );
  app.delete<ById>("/api/blind-tests/:id", opts, async (request, reply) => {
    await tests().remove(request.params.id);
    return reply.code(204).send();
  });
}
