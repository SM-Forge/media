import { beginPlanning, faultName, Planner } from "./autopilot/planner.js";
import { VideoService } from "./videos/service.js";
import { Connections } from "./posting/connections.js";
import { realPlatforms } from "./posting/real/index.js";
import { simulatedPlatforms } from "./posting/simulated.js";
import { Numbers, NUMBERS_CRON } from "./posting/numbers.js";
import { Sending, SENDING_CRON } from "./posting/sending.js";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { recordEvent } from "./activity/events.js";
import { buildServer } from "./api/server.js";
import { PostReminders, REMINDER_CRON } from "./calendar/reminders.js";
import { CalendarService } from "./calendar/service.js";
import { TelegramAnswers } from "./notify/answers.js";
import {
  AUTOPILOT_MESSAGES_CRON,
  AutopilotMessages,
} from "./notify/autopilot-messages.js";
import { DayView } from "./autopilot/day-view.js";
import { AutopilotService } from "./autopilot/service.js";
import {
  heardIn,
  POST_MESSAGES_CRON,
  PostMessages,
} from "./notify/post-messages.js";
import { telegramBot } from "./notify/telegram.js";
import { loadConfig } from "./config.js";
import { connect } from "./db/client.js";
import { runMigrations } from "./db/migrate.js";
import { JobQueue } from "./jobs/queue.js";
import { JobService } from "./jobs/service.js";
import { TrendService, type ScanRun } from "./trends/service.js";
import {
  Notifications,
  telegramSender,
  testMessage,
} from "./notify/notifications.js";
import { AiLimitService, storedBudget } from "./ai-limits/service.js";
import { OneYes } from "./autopilot/one-yes.js";
import { roomFor } from "./autopilot/ai-room.js";
import { Repairs, REPAIRS_CRON } from "./autopilot/repairs.js";
import { PipelineService } from "./pipeline/service.js";
import { StartService } from "./pipeline/starts.js";
import { TrySoon } from "./pipeline/soon.js";
import { StandstillLog } from "./pipeline/standstill.js";
import { BACKUP_CRON, DatabaseBackup } from "./storage/backups.js";
import { dumpDatabase, restoreDatabase } from "./storage/postgres-tools.js";
import { AssetService } from "./storage/assets.js";
import { checkStorage } from "./storage/check.js";
import { ObjectStore } from "./storage/object-store.js";
import { ensureSandbox, SANDBOX_CHANNEL } from "./channels/sandbox.js";
import { smoke } from "./smoke.js";
import { StyleService } from "./styles/service.js";
import { VoiceService } from "./voices/service.js";

const config = loadConfig();

/** TRD §6: how often the Studio looks for a step or a video that a stop left behind. */
const REPAIR_CRON = "*/5 * * * *";
/** FR-PL-12: every minute, so a video starts at most a minute after its hour. */
const START_CRON = "* * * * *";
/** TRD §9: the daily TTL sweep (rows only; the bucket's lifecycle rules delete the objects). */
const SWEEP_CRON = "17 3 * * *";

if (process.argv[2] === "storage-setup") {
  // Creates the bucket and its lifecycle rules (local MinIO; on R2 the owner can do it in the dashboard).
  if (!config.storage)
    throw new Error("R2_ENDPOINT is required for storage-setup");
  const store = new ObjectStore(config.storage);
  await store.setup();
  store.destroy();
  console.log(
    JSON.stringify({
      level: 30,
      msg: "storage ready",
      bucket: config.storage.bucket,
    }),
  );
} else if (process.argv[2] === "storage-check") {
  // V1-28: round trip, CORS from the Studio's origin and TTL rules, on MinIO or R2.
  //   infisical run --env=dev --path=/media-studio -- node dist/main.js storage-check
  if (!config.storage)
    throw new Error("R2_ENDPOINT is required for storage-check");
  const store = new ObjectStore(config.storage);
  try {
    const report = await checkStorage(store, config.publicUrl);
    console.log(
      JSON.stringify({
        level: report.ok ? 30 : 50,
        msg: "storage check",
        ...report,
      }),
    );
    process.exitCode = report.ok ? 0 : 1;
  } finally {
    store.destroy();
  }
} else if (process.argv[2] === "restore-database") {
  await restoreDatabase(process.argv[3]);
  console.log(JSON.stringify({ level: 30, msg: "Database restored" }));
} else if (process.argv[2] === "notify-test") {
  // V1-28b: one test message to the owner's chat (FR-NT-1), never the token.
  //   infisical run --env=dev --path=/media-studio -- node dist/main.js notify-test
  if (!config.telegram)
    throw new Error(
      "TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID are required for notify-test",
    );
  const sent = await telegramSender(config.telegram)(
    testMessage(config.publicUrl),
  );
  console.log(
    JSON.stringify({ level: sent ? 30 : 50, msg: "telegram test", sent }),
  );
  process.exitCode = sent ? 0 : 1;
} else if (process.argv[2] === "smoke") {
  // Queues one script job and waits for a worker (run the worker with WORKER_HANDLERS=noop).
  if (!config.databaseUrl)
    throw new Error("DATABASE_URL is required for smoke");
  const database = connect(config.databaseUrl);
  const queue = new JobQueue(config.databaseUrl);
  await queue.start();
  try {
    const status = await smoke(database.db, new JobService(database.db, queue));
    console.log(
      JSON.stringify({
        level: status === "waiting_owner" ? 30 : 50,
        msg: "smoke test",
        stepStatus: status,
      }),
    );
    process.exitCode = status === "waiting_owner" ? 0 : 1;
  } finally {
    await queue.stop();
    await database.close();
  }
} else if (process.argv[2] === "sandbox") {
  // Development only: the placeholder channel the pipeline uses before CP-1.
  if (!config.databaseUrl)
    throw new Error("DATABASE_URL is required for sandbox");
  const database = connect(config.databaseUrl);
  try {
    const id = await ensureSandbox(database.db);
    console.log(
      JSON.stringify({
        level: 30,
        msg: "sandbox channel ready",
        slug: SANDBOX_CHANNEL.slug,
        id,
      }),
    );
  } finally {
    await database.close();
  }
} else if (process.argv[2] === "migrate") {
  // The chart's migration job, and the `migrate` service in compose.yaml.
  if (!config.databaseUrl)
    throw new Error("DATABASE_URL is required to migrate");
  const database = connect(config.databaseUrl);
  try {
    await runMigrations(database);
    console.log(JSON.stringify({ level: 30, msg: "migrations applied" }));
  } finally {
    await database.close();
  }
} else {
  const database = config.databaseUrl ? connect(config.databaseUrl) : undefined;
  const queue = config.databaseUrl
    ? new JobQueue(config.databaseUrl)
    : undefined;
  const store = config.storage ? new ObjectStore(config.storage) : undefined;
  const assets =
    database && store ? new AssetService(database.db, store) : undefined;
  const trends =
    database && queue ? new TrendService(database.db, queue) : undefined;
  const voices =
    database && queue
      ? new VoiceService(database.db, queue, assets)
      : undefined;
  const styles =
    database && queue
      ? new StyleService(database.db, queue, { assets, store })
      : undefined;
  const jobs =
    database && queue
      ? new JobService(database.db, queue, assets, trends, voices, styles)
      : undefined;
  // FR-NT-1: off until the owner creates the Telegram bot (the token comes from Infisical).
  const log = {
    warn: (fields: Record<string, unknown>, msg: string) =>
      console.log(JSON.stringify({ level: 40, msg, ...fields })),
  };
  let autopilotMessages: AutopilotMessages | undefined;
  const sendTelegram = config.telegram
    ? telegramSender(config.telegram)
    : undefined;
  const notifications = new Notifications(
    database?.db,
    sendTelegram,
    config.publicUrl,
    log,
    () => autopilotMessages?.soon(),
  );
  if (jobs) jobs.onEvent(notifications.handle);
  console.log(
    JSON.stringify({
      level: 30,
      msg: "telegram notifications",
      enabled: notifications.enabled,
    }),
  );
  // Without one of them nothing is sent, and no company is called (FR-PO-8).
  const platforms =
    config.postingPlatforms === "simulated"
      ? simulatedPlatforms(Date.now, true)
      : config.postingPlatforms && realPlatforms(config.postingPlatforms);
  // FR-PO-2: the Studio works without the key; only accounts do not.
  console.log(
    JSON.stringify({
      level: config.vault ? 30 : 40,
      msg: config.vault
        ? "accounts can be connected"
        : "accounts cannot be connected: POSTING_TOKEN_KEY is not set",
      platforms: platforms ? [platforms.kind, ...platforms.on] : ["none"],
    }),
  );
  const pipeline =
    database && jobs ? new PipelineService(database.db, jobs) : undefined;
  const standstills = new StandstillLog(log.warn);
  const soon =
    pipeline &&
    new TrySoon(
      (videoId) => pipeline.repair(videoId),
      (found) => standstills.tried(found),
    );
  jobs?.onStandstill((found) => {
    standstills.stands(found);
    soon?.video(found.videoId);
  });
  const aiLimits =
    database && new AiLimitService(database.db, jobs !== undefined);
  const repairs =
    pipeline &&
    new Repairs({
      db: database!.db,
      pipeline,
      room: async () => roomFor(await aiLimits!.planningBudget()),
      tell: (event) => jobs!.emit(event),
      problem: (videoId, why) =>
        log.warn({ videoId, why }, "a repair of the Autopilot did not start"),
    });
  jobs?.onRepairDue((videoId) => {
    // One that does not start now does in a minute.
    void repairs?.run(videoId).catch(() => undefined);
  });
  await jobs?.start();
  if (queue && pipeline) {
    const starts = new StartService(database!.db, pipeline);
    // The hours that passed while the Studio was off come first.
    const repair = async () =>
      standstills.pass([...(await starts.due()), ...(await pipeline.repair())]);
    await repair();
    await queue.schedule("pipeline-repair", REPAIR_CRON, repair);
    await queue.schedule("video-starts", START_CRON, async () => {
      for (const found of await starts.due())
        if ("problem" in found) standstills.stands(found);
        else
          console.log(
            JSON.stringify({
              level: 30,
              msg: "video started at its hour",
              videoId: found.videoId,
            }),
          );
    });
  }
  const planner =
    database &&
    pipeline &&
    aiLimits &&
    new Planner({
      db: database.db,
      videos: new VideoService(database.db, pipeline),
      budget: (now) => aiLimits.planningBudget(now),
      scanCron: config.trendScanCron ?? null,
      tell: sendTelegram,
      problem: (channelId, error, what) =>
        log.warn(
          { channelId, what, error: faultName(error) },
          "the Autopilot could not plan; it tries again every minute",
        ),
    });
  if (queue && repairs)
    await queue.schedule("autopilot-repairs", REPAIRS_CRON, async () => {
      await repairs.run();
    });
  if (queue && assets) {
    await queue.schedule("asset-sweep", SWEEP_CRON, async () => {
      // First: a film that is still to be posted does not go with the others.
      await assets.keepPlanned();
      const deleted = await assets.sweep();
      await voices?.sweep();
      const capacity = await assets.capacity();
      if (capacity.alert) {
        notifications.handle({ type: "storage", bytes: capacity.bytes });
        await recordEvent(database!.db, {
          type: "storage_high",
          actor: "system",
          data: { bytes: capacity.bytes },
        });
      }
      console.log(
        JSON.stringify({
          level: capacity.alert ? 40 : 30,
          msg: "asset sweep",
          deleted,
          storageBytes: capacity.bytes,
          capacityAlert: capacity.alert,
        }),
      );
    });
  }
  if (queue && database) {
    const reminders = new PostReminders(
      database.db,
      sendTelegram,
      config.publicUrl,
      log,
    );
    await queue.schedule("post-reminders", REMINDER_CRON, async () => {
      await reminders.run();
    });
  }
  if (queue && trends) {
    const say = (msg: string, { started, skipped, faults }: ScanRun) => {
      // Every minute: a Stop or a search that still runs is no news.
      if (started === 0 && faults.length === 0) return;
      console.log(
        JSON.stringify({
          level: faults.length > 0 ? 40 : 30,
          msg,
          started,
          skipped,
          errors: faults.map(faultName),
        }),
      );
    };
    // What the Studio slept through; a fault here must not keep it from starting.
    await trends.catchUp(config.trendScanCron ?? null).then(
      (run) => say("daily trend scans, caught up", run),
      (error: unknown) =>
        log.warn({ error: faultName(error) }, "no trend scan was caught up"),
    );
    await queue.schedule("trend-channels", START_CRON, async () =>
      say("trend scans at the channels' hours", await trends.scheduled()),
    );
  }
  if (queue && trends && config.trendScanCron) {
    await queue.schedule("trend-daily", config.trendScanCron, async () => {
      const { started, skipped } = await trends.daily();
      console.log(
        JSON.stringify({
          level: 30,
          msg: "daily trend scans",
          started,
          skipped,
        }),
      );
    });
  }
  const backupStop = new AbortController();
  const databaseUrl = config.databaseUrl;
  const backup =
    queue && database && databaseUrl && store
      ? new DatabaseBackup(
          database.db,
          store,
          (file, signal) => dumpDatabase(databaseUrl, file, signal),
          sendTelegram,
          log,
        )
      : undefined;
  if (backup)
    await queue?.schedule("database-backup", BACKUP_CRON, () =>
      backup.run(backupStop.signal),
    );
  // `npm run build` puts the Vite output in dist/web, next to this file.
  const builtWeb = fileURLToPath(new URL("./web", import.meta.url));
  // FR-NT-3: only with posting. Without it Telegram is asked for nothing.
  let postMessages: PostMessages | undefined;
  let answers: TelegramAnswers | undefined;
  const sending =
    database && assets && config.vault && platforms
      ? new Sending({
          db: database.db,
          vault: config.vault,
          platforms,
          files: assets,
          tell: () => postMessages?.soon(),
          before: async () => answers?.caughtUp(),
          log,
          later: (ms, run) => void setTimeout(run, ms).unref(),
        })
      : undefined;
  // Without posting and the Autopilot, Telegram is asked for nothing.
  const bot = config.telegram && telegramBot(config.telegram);
  if (config.telegram && !bot && (sending || planner))
    log.warn(
      {},
      "no buttons in Telegram: a group needs TELEGRAM_USER_ID, whose answers count",
    );
  if (queue && database && sending) {
    const messages = new PostMessages({
      db: database.db,
      calendar: new CalendarService(database.db, sending),
      oneYes: new OneYes(database.db, sending),
      bot,
      manage: (platform, ref) => sending.manage(platform, ref),
      studioUrl: config.publicUrl,
      log,
    });
    postMessages = messages;
    await queue.schedule("posting", SENDING_CRON, () => sending.run());
    await queue.schedule("post-messages", POST_MESSAGES_CRON, async () => {
      await messages.run();
    });
  }
  if (queue && database && planner) {
    const messages = new AutopilotMessages({
      db: database.db,
      budget: (now) => storedBudget(database.db, now),
      planner,
      service: new AutopilotService(database.db, sending),
      bot,
      tell: sendTelegram,
      studioUrl: config.publicUrl,
      log,
    });
    autopilotMessages = messages;
    await queue.schedule("autopilot-messages", AUTOPILOT_MESSAGES_CRON, () =>
      messages.run(),
    );
  }
  if (database && bot && (postMessages || autopilotMessages)) {
    answers = new TelegramAnswers({
      bot,
      handle: async (press, more) => {
        if (press.data.startsWith("auto:") && autopilotMessages)
          await autopilotMessages.press(press);
        else await postMessages?.press(press, more);
      },
      heard: heardIn(database.db),
      log,
    });
    answers.start();
  }
  if (queue && database && config.vault && platforms) {
    const numbers = new Numbers({
      db: database.db,
      vault: config.vault,
      platforms,
      log,
    });
    await queue.schedule("numbers", NUMBERS_CRON, () => numbers.run());
  }
  const connections =
    database &&
    new Connections(
      database.db,
      config.vault,
      platforms,
      assets,
      sending,
      config.signInUrl,
    );
  if (queue && connections && config.vault && platforms) {
    await connections.renewDue();
    await queue.schedule("account-check", "15 * * * *", () =>
      connections.renewDue(),
    );
  }
  const app = buildServer({
    planner,
    aiLimits,
    connections,
    sending,
    webDir:
      config.webDir ??
      (existsSync(`${builtWeb}/index.html`) ? builtWeb : undefined),
    ping: database?.ping,
    jobs,
    trends,
    trendScanCron: config.trendScanCron ?? null,
    voices,
    styles,
    assets,
    store,
    db: database?.db,
    telegram: notifications.enabled,
    workerToken: config.workerToken,
    logLevel: config.logLevel,
  });
  await app.listen({ port: config.port, host: config.host });
  const asked =
    database &&
    new DayView(database.db, (now) => storedBudget(database.db, now));
  // Only now: nothing about the Autopilot may keep the Studio from starting.
  if (queue && planner)
    void beginPlanning(
      planner,
      () =>
        queue.schedule("autopilot-planner", START_CRON, async () => {
          await asked
            ?.promise()
            .catch((error: unknown) =>
              log.warn(
                { error: faultName(error) },
                "what the owner is asked was not written down; it is tried again",
              ),
            );
          await planner.run();
        }),
      (error) =>
        log.warn(
          { error: faultName(error) },
          "the Autopilot's planner is not scheduled yet; it is tried again",
        ),
    );
  const catchUp = backup?.run(backupStop.signal);
  for (const signal of ["SIGTERM", "SIGINT"] as const) {
    process.on(signal, () => {
      backupStop.abort();
      void app.close().then(async () => {
        await answers?.stop();
        await soon?.stop();
        await queue?.stop();
        // A call that is cut here is written down: the next start looks first.
        await Promise.race([
          sending?.drain(),
          new Promise((resolve) => setTimeout(resolve, 3_000)),
        ]);
        await catchUp;
        await notifications.drain();
        await postMessages?.drain();
        await autopilotMessages?.drain();
        store?.destroy();
        await database?.close();
        process.exit(0);
      });
    });
  }
}
