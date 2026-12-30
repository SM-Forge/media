import {
  WeekDraft,
  TopicPick,
  AutopilotChange,
  AutopilotForAllChange,
  AutopilotPause,
  AutopilotStop,
  DecisionQuery,
  HourLeft,
  NoteSeen,
  TopicGiven,
  TopicMoved,
  TopicOfHour,
  TopicRefused,
  TopicReleased,
  OneYesAnswer,
  OneYesChange,
} from "@media/schema";
import type { FastifyInstance } from "fastify";
import { DayView } from "../autopilot/day-view.js";
import { storedBudget } from "../ai-limits/service.js";
import { noteSeen } from "../notify/autopilot-messages.js";
import { previewWeek } from "../autopilot/week.js";
import type { Planner } from "../autopilot/planner.js";
import { listDecisions } from "../autopilot/log.js";
import { OneYes } from "../autopilot/one-yes.js";
import { AutopilotService } from "../autopilot/service.js";
import type { Db } from "../db/client.js";
import { ConflictError, LOAD_AGAIN } from "../errors.js";
import type { Sending } from "../posting/sending.js";
import { need, parse } from "./errors.js";
import { uuidParam } from "./worker.js";

/** An answer about an hour. A page from before the decision was sent with it cannot say what it saw. */
const ofHour: typeof parse = (schema, body, what) => {
  if (typeof body === "object" && body && !("decision" in body))
    throw new ConflictError(LOAD_AGAIN);
  return parse(schema, body, what);
};

/** The Autopilot's settings, its Stop, its pause and its log (FR-AP-1 to FR-AP-4). Every change answers with the whole. */
export function registerAutopilotRoutes(
  app: FastifyInstance,
  database: Db | undefined,
  /** What a platform has already is given back at a Stop. */
  sending?: Sending,
  planner?: Planner,
  /** `TREND_SCAN_CRON`: when channels that follow the Studio are searched. */
  scanCron?: string | null,
): void {
  const db = () => need(database, "the database");
  const service = () => new AutopilotService(db(), sending);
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
  app.post<{ Params: { id: string } }>(
    "/api/channels/:id/autopilot/week",
    { preHandler: uuidParam },
    (request) =>
      previewWeek(
        db(),
        request.params.id,
        parse(WeekDraft, request.body, "invalid week"),
        Date.now(),
        scanCron,
      ),
  );
  app.post<{ Params: { id: string } }>(
    "/api/channels/:id/autopilot/pick",
    { preHandler: uuidParam },
    (request) =>
      need(planner, "the planner").pick(
        request.params.id,
        ofHour(TopicPick, request.body, "invalid topic"),
      ),
  );
  type OfChannel = { Params: { id: string } };
  app.put<OfChannel>(
    "/api/channels/:id/autopilot/hour",
    { preHandler: uuidParam },
    (request) =>
      need(planner, "the planner").leave(
        request.params.id,
        ofHour(HourLeft, request.body, "invalid hour"),
      ),
  );
  app.post<OfChannel>(
    "/api/channels/:id/autopilot/topic",
    { preHandler: uuidParam },
    (request) =>
      need(planner, "the planner").give(
        request.params.id,
        ofHour(TopicGiven, request.body, "invalid topic"),
      ),
  );
  app.post<OfChannel>(
    "/api/channels/:id/autopilot/refuse",
    { preHandler: uuidParam },
    (request) =>
      need(planner, "the planner").refuse(
        request.params.id,
        ofHour(TopicRefused, request.body, "invalid topic"),
      ),
  );
  app.post<OfChannel>(
    "/api/channels/:id/autopilot/release",
    { preHandler: uuidParam },
    (request) =>
      need(planner, "the planner").release(
        request.params.id,
        ofHour(TopicReleased, request.body, "invalid hour"),
      ),
  );
  app.post<OfChannel>(
    "/api/channels/:id/autopilot/move",
    { preHandler: uuidParam },
    (request) =>
      need(planner, "the planner").move(
        request.params.id,
        ofHour(TopicMoved, request.body, "invalid move"),
      ),
  );
  app.post<OfChannel>(
    "/api/channels/:id/autopilot/remove",
    { preHandler: uuidParam },
    (request) =>
      need(planner, "the planner").remove(
        request.params.id,
        ofHour(TopicOfHour, request.body, "invalid topic"),
      ),
  );
  app.post<OfChannel>(
    "/api/channels/:id/autopilot/start",
    { preHandler: uuidParam },
    (request) =>
      need(planner, "the planner").startNow(
        request.params.id,
        ofHour(TopicOfHour, request.body, "invalid topic"),
      ),
  );
  // The daily view (FR-AP-8): it only reads what is stored about the AIs.
  let view: DayView | undefined;
  const daily = () =>
    (view ??= new DayView(db(), (now) => storedBudget(db(), now)));
  app.get("/api/autopilot/day", () => daily().page());
  app.get("/api/autopilot/count", () => daily().count());
  app.put("/api/autopilot/notes/seen", async (request) => {
    const its = parse(NoteSeen, request.body, "invalid note");
    const now = Date.now();
    return noteSeen(db(), its, { now, budget: await storedBudget(db(), now) });
  });
  const stopped = (body: unknown) => {
    const its = parse(AutopilotStop, body, "invalid change of the Stop");
    // "Go on" without the Stop it is about could end a newer one.
    if (!its.stopped && its.shown === undefined)
      throw new ConflictError(LOAD_AGAIN);
    return its;
  };
  app.put("/api/autopilot/stop", (request) => {
    const its = stopped(request.body);
    return service().stop(its.stopped, its.shown);
  });
  app.put<{ Params: { id: string } }>(
    "/api/channels/:id/autopilot/stop",
    { preHandler: uuidParam },
    (request) => {
      const its = stopped(request.body);
      return service().stopChannel(request.params.id, its.stopped, its.shown);
    },
  );
  app.put<{ Params: { id: string } }>(
    "/api/channels/:id/autopilot/pause",
    { preHandler: uuidParam },
    (request) => {
      const { shown } = parse(
        AutopilotPause,
        request.body,
        "only a pause can be ended",
      );
      if (!shown) throw new ConflictError(LOAD_AGAIN);
      return service().goOn(request.params.id, shown);
    },
  );
  // The one yes for a finished video (FR-AP-5).
  const oneYes = () => new OneYes(db(), sending);
  type OfVideo = { Params: { id: string } };
  const video = { preHandler: uuidParam };
  app.get("/api/autopilot/waiting", () => oneYes().waiting());
  app.get<OfVideo>("/api/videos/:id/yes", video, (request) =>
    oneYes().offer(request.params.id),
  );
  app.post<OfVideo>("/api/videos/:id/yes", video, (request) =>
    oneYes().yes(
      request.params.id,
      parse(OneYesAnswer, request.body, "invalid yes"),
    ),
  );
  app.post<OfVideo>("/api/videos/:id/no", video, (request) =>
    oneYes().no(request.params.id),
  );
  app.post<OfVideo>("/api/videos/:id/change", video, (request) => {
    parse(OneYesChange, request.body, "only the film is changed here");
    return oneYes().change(request.params.id);
  });
  app.get("/api/autopilot/log", (request) =>
    listDecisions(db(), parse(DecisionQuery, request.query, "invalid query")),
  );
}
