import {
  EventQuery,
  NotificationsClear,
  NotificationsRead,
  NotificationsRestore,
} from "@media/schema";
import type { FastifyInstance } from "fastify";
import {
  clearNotifications,
  listEvents,
  markRead,
  notifications,
  restoreNotifications,
} from "../activity/events.js";
import { studioStatus } from "../activity/runs.js";
import type { Db } from "../db/client.js";
import { RejectedError } from "../errors.js";
import { need } from "./errors.js";

/** What happens now (FR-UI-3, FR-PL-10), what happened (FR-UI-4) and what to tell the owner (FR-NT-2). */
export function registerActivityRoutes(
  app: FastifyInstance,
  deps: { db: Db | undefined },
): void {
  const db = (): Db => need(deps.db, "the database");

  app.get("/api/status", async () => studioStatus(db()));
  app.get("/api/events", async (request) => {
    const query = EventQuery.safeParse(request.query);
    if (!query.success)
      throw new RejectedError("invalid query", query.error.issues);
    return listEvents(db(), query.data);
  });
  app.get("/api/notifications", async () => notifications(db()));
  app.post("/api/notifications/read", async (request) => {
    const which = NotificationsRead.safeParse(request.body);
    if (!which.success)
      throw new RejectedError("invalid request", which.error.issues);
    await markRead(db(), which.data);
    return notifications(db());
  });
  app.post("/api/notifications/clear", async (request) => {
    const body = NotificationsClear.safeParse(request.body);
    if (!body.success)
      throw new RejectedError("invalid request", body.error.issues);
    return clearNotifications(db(), body.data.upTo);
  });
  app.post("/api/notifications/restore", async (request) => {
    const body = NotificationsRestore.safeParse(request.body);
    if (!body.success)
      throw new RejectedError("invalid request", body.error.issues);
    await restoreNotifications(db(), body.data.clearedAt);
    return notifications(db());
  });
}
