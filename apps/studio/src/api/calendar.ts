import {
  CalendarQuery,
  Platform,
  PostAction,
  PostPlan,
  PostUpdate,
  type Calendar,
  type PostStory,
} from "@media/schema";
import type { FastifyInstance } from "fastify";
import type { CalendarService } from "../calendar/service.js";
import { need, parse } from "./errors.js";
import { uuidParam } from "./worker.js";

/** The calendar (FR-CA-1, FR-CA-3, FR-PO-3 to FR-PO-5). A change answers with the video's posts. */
export function registerCalendarRoutes(
  app: FastifyInstance,
  deps: { calendar: CalendarService | undefined },
): void {
  const calendar = (): CalendarService => need(deps.calendar, "the database");

  app.get("/api/calendar", async (request): Promise<Calendar> =>
    calendar().read(parse(CalendarQuery, request.query, "invalid query")),
  );
  app.put<{ Params: { id: string } }>(
    "/api/videos/:id/posts",
    { preHandler: uuidParam },
    async (request) =>
      calendar().plan(
        request.params.id,
        parse(PostPlan, request.body, "invalid plan"),
      ),
  );
  app.post<{ Params: { id: string } }>(
    "/api/videos/:id/posts",
    { preHandler: uuidParam },
    async (request) =>
      calendar().act(
        request.params.id,
        parse(PostAction, request.body, "invalid action"),
      ),
  );
  app.get<{ Params: { id: string; platform: string } }>(
    "/api/videos/:id/posts/:platform",
    { preHandler: uuidParam },
    async (request): Promise<PostStory> =>
      calendar().story(
        request.params.id,
        parse(Platform, request.params.platform, "unknown platform"),
      ),
  );
  app.patch<{ Params: { id: string; platform: string } }>(
    "/api/videos/:id/posts/:platform",
    { preHandler: uuidParam },
    async (request) =>
      calendar().update(
        request.params.id,
        parse(Platform, request.params.platform, "unknown platform"),
        parse(PostUpdate, request.body, "invalid post"),
      ),
  );
}
