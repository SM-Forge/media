import type { Planner } from "../autopilot/planner.js";
import { AiLimitService } from "../ai-limits/service.js";
import { Connections } from "../posting/connections.js";
import { registerAccounts } from "./accounts.js";
import { createServer } from "node:http";
import type { Socket } from "node:net";
import Fastify, { type FastifyInstance } from "fastify";
import { ChannelDeletion } from "../channels/delete.js";
import { ChannelService } from "../channels/service.js";
import { LibraryService } from "../library/service.js";
import type { Db } from "../db/client.js";
import type { JobService } from "../jobs/service.js";
import type { AssetService } from "../storage/assets.js";
import type { ObjectStore } from "../storage/object-store.js";
import { PipelineService } from "../pipeline/service.js";
import { awakeUntil, StartService } from "../pipeline/starts.js";
import { VideoService } from "../videos/service.js";
import { registerAssetRoutes } from "./assets.js";
import { CalendarService } from "../calendar/service.js";
import { registerCalendarRoutes } from "./calendar.js";
import { OnboardingService } from "../samples/service.js";
import { registerOnboardingRoutes } from "./onboarding.js";
import { registerCatalogRoutes } from "./catalog.js";
import { registerChannelRoutes } from "./channels.js";
import { registerLibraryRoutes } from "./library.js";
import { registerSearchRoutes } from "./search.js";
import { SpaceService } from "../storage/space.js";
import { registerStorageRoutes } from "./storage.js";
import type { Sending } from "../posting/sending.js";
import { PostingService } from "../posting/service.js";
import { registerNumbersRoutes } from "./numbers.js";
import { registerPostingRoutes } from "./posting.js";
import { registerSettingsRoutes } from "./settings.js";
import { registerStepRoutes } from "./steps.js";
import { registerStyleRoutes } from "./styles.js";
import { registerTrendRoutes } from "./trends.js";
import type { StyleService } from "../styles/service.js";
import { TopicLibrary } from "../trends/library.js";
import { DiscoveryService } from "../trends/preferences.js";
import type { TrendService } from "../trends/service.js";
import { AvatarService } from "../channels/avatars.js";
import { BlindTestService } from "../voices/blind-tests.js";
import { SampleService } from "../voices/samples.js";
import type { VoiceService } from "../voices/service.js";
import { registerVoiceRoutes } from "./voices.js";
import { registerVideoRoutes } from "./videos.js";
import { need, registerErrorHandler } from "./errors.js";
import { registerActivityRoutes } from "./activity.js";
import { registerAutopilotRoutes } from "./autopilot.js";
import { registerAuth, type AuthHook } from "./auth.js";
import { registerWebRoutes } from "./web.js";
import { registerWorkerRoutes } from "./worker.js";

export interface ServerDeps {
  /** The part that posts (FR-PO-5 to FR-PO-7); absent while no platform is connected. */
  sending?: Sending | undefined;
  connections?: Connections | undefined;
  /** Readiness probe for the database; absent when the Studio runs without one. */
  ping?: () => Promise<void>;
  /** Owner auth hook (no-op in v1). */
  auth?: AuthHook;
  /** WORKER_TOKEN for /api/worker/**; unset refuses every worker call. */
  workerToken?: string | undefined;
  /** The job queue; unset answers 503 on the worker routes. */
  jobs?: JobService | undefined;
  /** Trend scans (FR-TP-2); unset answers 503 on the topic routes. */
  trends?: TrendService | undefined;
  /** `TREND_SCAN_CRON`, what a channel without discovery preferences follows; null when off. */
  trendScanCron?: string | null;
  /** The Voice Lab (FR-VO-7); unset answers 503 on its routes. */
  voices?: VoiceService | undefined;
  /** STYLE.md from reference videos (FR-CH-5); unset answers 503 on its routes. */
  styles?: StyleService | undefined;
  /** Object storage; unset answers 503 on the asset routes. */
  assets?: AssetService | undefined;
  /** The object store itself, for channel export and import (streamed through the Studio). */
  store?: ObjectStore | undefined;
  /** Drizzle, for the routes that read the database directly. */
  db?: Db | undefined;
  /** Share the demand for readings with the automatic planner. */
  aiLimits?: AiLimitService;
  planner?: Planner | undefined;
  /** Whether Telegram messages are set up (FR-NT-1); never the token. */
  telegram?: boolean;
  /** The built web app (dist/web); unset serves the API only. */
  webDir?: string | undefined;
  claimWaitMs?: number;
  claimPollMs?: number;
  logLevel?: string;
}

export interface RouteEntry {
  method: string;
  url: string;
}

declare module "fastify" {
  interface FastifyInstance {
    /** Every /api route registered on this instance; the NFR-6 test walks this list. */
    apiRoutes: RouteEntry[];
  }
}

// Allow short requests to finish and leave 8 s of Docker's default stop
// window for the queue, notifications and database to close.
const SHUTDOWN_GRACE_MS = 2_000;

function drainConnectionsOnClose(app: FastifyInstance) {
  const sockets = new Map<Socket, number>();
  let closing = false;
  let deadline: NodeJS.Timeout | undefined;

  app.server.on("connection", (socket) => {
    if (closing) {
      socket.destroy();
      return;
    }
    sockets.set(socket, 0);
    socket.once("close", () => sockets.delete(socket));
  });
  app.server.prependListener("request", ({ socket }, response) => {
    sockets.set(socket, sockets.get(socket)! + 1);
    response.once("finish", () => {
      const pending = sockets.get(socket)! - 1;
      sockets.set(socket, pending);
      if (closing && pending === 0) socket.destroySoon();
    });
  });
  app.addHook("preClose", async () => {
    closing = true;
    // Node's idle sweep can miss unused sockets. Fastify's force-close
    // option also cuts active responses, so use Node's force close at the deadline.
    for (const [socket, pending] of sockets) {
      if (pending === 0) socket.destroy();
    }
    deadline = setTimeout(
      () => app.server.closeAllConnections(),
      SHUTDOWN_GRACE_MS,
    ).unref();
  });
  app.addHook("onClose", async () => clearTimeout(deadline));
}

export function buildServer(deps: ServerDeps = {}): FastifyInstance {
  // Fastify logs JSON to stdout (NFR-5). Never log bodies, secrets or URLs with tokens.
  const app = Fastify({
    // Keep every connection on the server we drain. With its default factory,
    // Fastify can create a second listener when the host is "localhost".
    serverFactory: (handler, options) => {
      const server = createServer(handler);
      server.keepAliveTimeout = options.keepAliveTimeout as number;
      server.requestTimeout = options.requestTimeout as number;
      return server;
    },
    forceCloseConnections: false,
    logger: deps.logLevel
      ? { level: deps.logLevel, redact: ["req.headers.authorization"] }
      : false,
  });
  drainConnectionsOnClose(app);
  const apiRoutes: RouteEntry[] = [];
  app.decorate("apiRoutes", apiRoutes);
  app.addHook("onRoute", (route) => {
    if (route.url !== "/api" && !route.url.startsWith("/api/")) return;
    for (const method of [route.method].flat())
      if (method !== "HEAD") apiRoutes.push({ method, url: route.url });
  });

  registerAuth(app, { owner: deps.auth, workerToken: deps.workerToken });
  registerErrorHandler(app);
  let requests = 0;
  app.addHook("onRequest", async (_request, reply) => {
    requests += 1;
    // A private app: no answer of it belongs in a search engine.
    reply.header("x-robots-tag", "noindex, nofollow");
  });

  // Probes run every few seconds: keep them out of the info logs.
  const probe = { logLevel: "warn" as const };
  app.get("/health", probe, async () => ({ status: "ok" as const }));
  app.get("/ready", probe, async (_req, reply) => {
    if (!deps.ping) return { status: "ok", db: "absent" };
    try {
      await deps.ping();
      return { status: "ok", db: "ok" };
    } catch {
      return reply.code(503).send({ status: "unavailable", db: "error" });
    }
  });
  app.get("/metrics", probe, async (_req, reply) =>
    reply
      .type("text/plain; version=0.0.4")
      .send(
        `# TYPE http_requests_total counter\nhttp_requests_total ${requests}\n`,
      ),
  );
  app.get("/api", async () => ({ service: "media-studio" }));
  const limits =
    deps.aiLimits ?? (deps.db && new AiLimitService(deps.db, !!deps.jobs));
  app.get("/api/ai-limits", () => need(limits, "AI limits").budget());
  deps.jobs?.onEvent((e) => {
    if (e.type === "done" || (e.type === "gate" && e.kind === "publish_pack"))
      limits?.finished();
  });
  registerWorkerRoutes(app, {
    limits,
    jobs: deps.jobs,
    assets: deps.assets,
    sending: deps.sending,
    awakeUntil: async () => deps.db && awakeUntil(deps.db),
    claimWaitMs: deps.claimWaitMs,
    claimPollMs: deps.claimPollMs,
  });
  registerAssetRoutes(app, { assets: deps.assets, db: deps.db });
  registerCatalogRoutes(app, { db: deps.db });
  registerSearchRoutes(app, { db: deps.db });
  registerCalendarRoutes(app, {
    calendar: deps.db && new CalendarService(deps.db, deps.sending),
  });
  registerPostingRoutes(
    app,
    deps.db && new PostingService(deps.db, deps.sending),
  );
  registerNumbersRoutes(app, deps.db);
  registerAutopilotRoutes(
    app,
    deps.db,
    deps.sending,
    deps.planner,
    deps.trendScanCron,
  );
  registerSettingsRoutes(app, {
    db: deps.db,
    assets: deps.assets,
    telegram: deps.telegram ?? false,
    store: deps.store,
  });
  registerStorageRoutes(app, {
    space: deps.db && deps.assets && new SpaceService(deps.db, deps.assets),
  });
  registerActivityRoutes(app, { db: deps.db });
  const channels =
    deps.db &&
    new ChannelService(deps.db, {
      store: deps.store,
      assets: deps.assets,
      sending: deps.sending,
    });
  registerLibraryRoutes(app, {
    library: deps.db
      ? new LibraryService(deps.db, { assets: deps.assets, store: deps.store })
      : undefined,
  });
  const pipeline =
    deps.db && deps.jobs ? new PipelineService(deps.db, deps.jobs) : undefined;
  const videos =
    deps.db && pipeline
      ? new VideoService(deps.db, pipeline, deps.assets)
      : undefined;
  const starts =
    deps.db && pipeline ? new StartService(deps.db, pipeline) : undefined;
  const deletion =
    deps.db &&
    new ChannelDeletion(deps.db, deps.jobs, videos, deps.assets, deps.sending);
  registerOnboardingRoutes(app, {
    onboarding:
      deps.db &&
      deletion &&
      new OnboardingService(deps.db, deletion, deps.telegram ?? false),
  });
  registerAccounts(
    app,
    deps.connections ??
      (deps.db && new Connections(deps.db, undefined, undefined, deps.assets)),
  );
  registerChannelRoutes(app, {
    channels,
    sending: deps.sending,
    deletion,
    avatars: deps.db && new AvatarService(deps.db),
  });
  registerVideoRoutes(app, { videos, starts });
  registerStepRoutes(app, {
    pipeline,
    videos,
    sending: deps.sending,
  });
  registerTrendRoutes(app, {
    trends: deps.trends,
    discovery:
      deps.db && new DiscoveryService(deps.db, deps.trendScanCron ?? null),
    videos,
    library: deps.db && new TopicLibrary(deps.db),
  });
  registerStyleRoutes(app, { styles: deps.styles });
  registerVoiceRoutes(app, {
    voices: deps.voices,
    samples: deps.db
      ? new SampleService(deps.db, { assets: deps.assets, store: deps.store })
      : undefined,
    blindTests:
      deps.db && deps.voices
        ? new BlindTestService(deps.db, deps.voices)
        : undefined,
  });
  if (deps.webDir) registerWebRoutes(app, deps.webDir);
  return app;
}
