import { randomUUID } from "node:crypto";
import {
  LIFECYCLE_DAYS,
  type LifecycleRule,
  type ObjectStore,
} from "./object-store.js";

/** What `storage-check` found; `ok` is false when anything must be fixed. */
export interface StorageReport {
  ok: boolean;
  bucket: string;
  /** Presigned PUT, size check, presigned GET of one small object, then its deletion. */
  roundTrip: "ok" | string;
  /** The browser's view: a preflight for the upload, and the download's CORS header. */
  cors: "ok" | string;
  /** The TTL rules (TRD §9); `unreadable` when the token may not read them (check them in the dashboard). */
  lifecycle: "ok" | "unreadable" | string[];
}

/**
 * What is wrong with a bucket's lifecycle rules (TRD §9): each expiring
 * prefix deletes after its number of days, and nothing ever expires `keep/`.
 */
export function lifecycleProblems(rules: LifecycleRule[]): string[] {
  const problems: string[] = [];
  const enabled = rules.filter((r) => r.enabled);
  for (const [prefix, days] of Object.entries(LIFECYCLE_DAYS)) {
    const rule = enabled.find((r) => r.prefix === prefix);
    if (!rule) problems.push(`no enabled rule deletes ${prefix}`);
    else if (rule.days !== days)
      problems.push(
        `${prefix} expires after ${rule.days ?? "no"} days, not ${days}`,
      );
  }
  for (const rule of enabled)
    if (rule.days !== undefined && "keep/".startsWith(rule.prefix))
      problems.push(
        `a rule on "${rule.prefix}" would delete keep/ objects after ${rule.days} days`,
      );
  return problems;
}

const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/**
 * Checks the bucket the Studio is configured with, the way the Studio and the
 * browser use it (V1-28): run it on MinIO now, and on R2 once the owner has
 * created `media-dev`. The test object lives under `ttl-14d/` and is deleted
 * at the end (it would expire anyway).
 */
export async function checkStorage(
  store: ObjectStore,
  origin: string,
  fetchImpl: typeof fetch = fetch,
): Promise<StorageReport> {
  const key = `ttl-14d/_storage-check/${randomUUID()}.txt`;
  const body = `storage check ${new Date().toISOString()}`;
  let roundTrip: StorageReport["roundTrip"] = "ok";
  let cors: StorageReport["cors"] = "ok";
  try {
    const put = await store.presignPut(key, "text/plain", body.length);
    const preflight = await fetchImpl(put, {
      method: "OPTIONS",
      headers: {
        origin,
        "access-control-request-method": "PUT",
        "access-control-request-headers": "content-type",
      },
    });
    if (!allows(preflight, origin))
      cors = `the upload preflight from ${origin} is refused (HTTP ${preflight.status})`;
    const uploaded = await fetchImpl(put, {
      method: "PUT",
      headers: { "content-type": "text/plain" },
      body,
    });
    if (!uploaded.ok) throw new Error(`upload: HTTP ${uploaded.status}`);
    const size = await store.size(key);
    if (size !== body.length)
      throw new Error(
        `verify: size ${size ?? "missing"}, expected ${body.length}`,
      );
    const downloaded = await fetchImpl(await store.presignGet(key), {
      headers: { origin },
    });
    if (!downloaded.ok) throw new Error(`download: HTTP ${downloaded.status}`);
    if ((await downloaded.text()) !== body)
      throw new Error("download: the bytes differ");
    if (cors === "ok" && !allows(downloaded, origin))
      cors = `downloads are not readable from ${origin} (no CORS header)`;
  } catch (error) {
    roundTrip = message(error);
  } finally {
    await store.remove([key]).catch(() => undefined);
  }

  let lifecycle: StorageReport["lifecycle"];
  const rules = await store.lifecycle();
  if (rules === "unreadable") lifecycle = "unreadable";
  else {
    const problems = lifecycleProblems(rules);
    lifecycle = problems.length === 0 ? "ok" : problems;
  }
  return {
    // Unreadable rules are a warning: a bucket-scoped token may not read them.
    ok: roundTrip === "ok" && cors === "ok" && !Array.isArray(lifecycle),
    bucket: store.config.bucket,
    roundTrip,
    cors,
    lifecycle,
  };
}

function allows(res: Response, origin: string): boolean {
  const allowed = res.headers.get("access-control-allow-origin");
  return res.ok && (allowed === "*" || allowed === origin);
}
