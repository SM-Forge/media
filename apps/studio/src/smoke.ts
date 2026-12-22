import type { StepStatus } from "@media/schema";
import { eq } from "drizzle-orm";
import type { Db } from "./db/client.js";
import { channel, step, video } from "./db/schema.js";
import type { JobService } from "./jobs/service.js";

export const SMOKE_CHANNEL_SLUG = "smoke-test";

export interface SmokeOptions {
  timeoutMs?: number;
  pollMs?: number;
}

/**
 * The pipeline smoke test (V1-09): queue one `script` job on an archived
 * smoke-test channel and wait until a worker has handled it. With a no-op
 * worker (WORKER_HANDLERS=noop) the step ends in `waiting_owner`. Returns the
 * step's final status, or `running` after the timeout.
 */
export async function smoke(
  db: Db,
  jobs: JobService,
  { timeoutMs = 120_000, pollMs = 500 }: SmokeOptions = {},
): Promise<StepStatus> {
  const channelId = await smokeChannel(db);
  const [v] = await db
    .insert(video)
    .values({
      channelId,
      title: `Smoke test ${new Date().toISOString()}`,
      topic: { type: "text", text: "smoke test" },
    })
    .returning({ id: video.id });
  const [s] = await db
    .insert(step)
    .values({ videoId: v!.id, kind: "script", version: 1 })
    .returning({ id: step.id });
  await jobs.enqueueStep(s!.id);
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const [row] = await db
      .select({ status: step.status })
      .from(step)
      .where(eq(step.id, s!.id));
    if (row!.status !== "running" || Date.now() >= deadline) return row!.status;
    await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
}

async function smokeChannel(db: Db): Promise<string> {
  const [existing] = await db
    .select({ id: channel.id })
    .from(channel)
    .where(eq(channel.slug, SMOKE_CHANNEL_SLUG));
  if (existing) return existing.id;
  const [created] = await db
    .insert(channel)
    .values({
      slug: SMOKE_CHANNEL_SLUG,
      name: "Smoke test",
      language: "en",
      platforms: ["instagram"],
      brandKit: {
        palette: {
          bg: "#ffffff",
          grid: "#eeeeee",
          fg: "#111111",
          muted: "#777777",
          card: "#f5f5f5",
          accent: "#0066ff",
          accentSoft: "#cce0ff",
          warn: "#ff6600",
        },
        font: "Inter",
        mono: "JetBrains Mono",
        radius: 12,
        captionStyle: "plain",
        logoAssetId: null,
      },
      ctaKeyword: "SMOKE",
      voice: { source: "library", engine: "kokoro", voice: "af_heart" },
      agentOrder: ["claude-cli", "codex-cli"],
      // Hidden from the channel list: it only exists for smoke tests.
      archivedAt: new Date(),
    })
    .returning({ id: channel.id });
  return created!.id;
}
