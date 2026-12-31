import { execFileSync } from "node:child_process";
import type { TestProject } from "vitest/node";

// Starts throwaway Postgres 17 and MinIO containers for the Studio's tests,
// unless TEST_DATABASE_URL / TEST_S3_ENDPOINT point at running ones. The
// credentials are non-secret test values, never reused anywhere.
const POSTGRES =
  "postgres:17@sha256:1b1eb5b6a5814539681da4115da7c68dba070af277f94e0a771b05d3b2ff4b3a";
const MINIO =
  "cgr.dev/chainguard/minio@sha256:bfa661bc333439608b9b8c84e97db9c9129345c03f200de971f75ab80f97f01b";
export const S3_TEST_CREDENTIALS = {
  accessKeyId: "media-test",
  secretAccessKey: "test-only-secret",
};

declare module "vitest" {
  export interface ProvidedContext {
    databaseUrl: string;
    s3Endpoint: string;
  }
}

const docker = (...args: string[]) =>
  execFileSync("docker", args, { encoding: "utf8" }).trim();
const hostPort = (id: string, port: string) =>
  docker("port", id, port).split("\n")[0]!.split(":").pop();

async function until(check: () => Promise<boolean> | boolean, what: string) {
  for (let i = 0; i < 120; i++) {
    try {
      if (await check()) return;
    } catch {
      // not ready yet
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`${what} did not start`);
}

export default async function setup(project: TestProject) {
  const started: string[] = [];

  if (process.env.TEST_DATABASE_URL)
    project.provide("databaseUrl", process.env.TEST_DATABASE_URL);
  else {
    const id = docker(
      "run",
      "-d",
      "--rm",
      "-e",
      "POSTGRES_PASSWORD=test-only",
      "-e",
      "POSTGRES_DB=media_test",
      "-p",
      "127.0.0.1::5432",
      POSTGRES,
      // Its data is thrown away: it never waits until the disk has it.
      ...["fsync", "synchronous_commit", "full_page_writes"].flatMap(
        (safety) => ["-c", `${safety}=off`],
      ),
    );
    started.push(id);
    await until(() => {
      docker(
        "exec",
        id,
        "pg_isready",
        "-U",
        "postgres",
        "-d",
        "media_test",
        "-h",
        "127.0.0.1",
      );
      return true;
    }, "Postgres");
    project.provide(
      "databaseUrl",
      `postgres://postgres:test-only@127.0.0.1:${hostPort(id, "5432/tcp")}/media_test`,
    );
  }

  if (process.env.TEST_S3_ENDPOINT)
    project.provide("s3Endpoint", process.env.TEST_S3_ENDPOINT);
  else {
    const id = docker(
      "run",
      "-d",
      "--rm",
      "-e",
      `MINIO_ROOT_USER=${S3_TEST_CREDENTIALS.accessKeyId}`,
      "-e",
      `MINIO_ROOT_PASSWORD=${S3_TEST_CREDENTIALS.secretAccessKey}`,
      "-p",
      "127.0.0.1::9000",
      MINIO,
      "server",
      "/data",
    );
    started.push(id);
    const endpoint = `http://127.0.0.1:${hostPort(id, "9000/tcp")}`;
    await until(
      async () => (await fetch(`${endpoint}/minio/health/ready`)).ok,
      "MinIO",
    );
    project.provide("s3Endpoint", endpoint);
  }

  return () => {
    // `-v` as well: this removal races the one `--rm` starts, and when it wins
    // without `-v` Postgres's anonymous volume stays behind (about 80 MB a run).
    for (const id of started) docker("rm", "-f", "-v", id);
  };
}
