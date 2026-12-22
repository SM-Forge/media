import { execFileSync } from "node:child_process";
import type { TestProject } from "vitest/node";

// Starts a throwaway Postgres 17 for the Studio's database tests, unless
// TEST_DATABASE_URL points at one. Local test containers use a non-secret
// dev password that is never reused anywhere.
const IMAGE =
  "postgres:17@sha256:1b1eb5b6a5814539681da4115da7c68dba070af277f94e0a771b05d3b2ff4b3a";

declare module "vitest" {
  export interface ProvidedContext {
    databaseUrl: string;
  }
}

const docker = (...args: string[]) =>
  execFileSync("docker", args, { encoding: "utf8" }).trim();

export default async function setup(project: TestProject) {
  if (process.env.TEST_DATABASE_URL) {
    project.provide("databaseUrl", process.env.TEST_DATABASE_URL);
    return;
  }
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
    IMAGE,
  );
  const port = docker("port", id, "5432/tcp").split(":").pop();
  for (let i = 0; i < 60; i++) {
    try {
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
      break;
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  project.provide(
    "databaseUrl",
    `postgres://postgres:test-only@127.0.0.1:${port}/media_test`,
  );
  return () => {
    docker("rm", "-f", id);
  };
}
