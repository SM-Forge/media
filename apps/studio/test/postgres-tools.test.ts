import { execFile } from "node:child_process";
import { afterEach, expect, test, vi } from "vitest";
import {
  dumpDatabase,
  restoreDatabase,
} from "../src/storage/postgres-tools.js";

vi.mock("node:child_process", () => ({ execFile: vi.fn() }));

const exec = vi.mocked(execFile);
const signal = new AbortController().signal;
const ok = () =>
  exec.mockImplementation((_name, _args, _options, callback) => {
    (callback as (error: null) => void)(null);
    return {} as ReturnType<typeof execFile>;
  });

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

test("NFR-5: pg_dump passes only libpq credentials in its environment and sanitizes errors", async () => {
  ok();
  vi.stubEnv("R2_SECRET_ACCESS_KEY", "not-for-postgres");
  const url =
    "postgres://test-role:pass%21@[::1]:5433/backup%20test?sslmode=verify-full";
  await dumpDatabase(url, "/tmp/test.dump", signal);
  expect(exec).toHaveBeenCalledWith(
    "pg_dump",
    expect.arrayContaining([
      "--format=custom",
      "--no-password",
      "/tmp/test.dump",
    ]),
    expect.objectContaining({
      env: expect.objectContaining({
        PGHOST: "::1",
        PGPORT: "5433",
        PGDATABASE: "backup test",
        PGUSER: "test-role",
        PGPASSWORD: "pass!",
        PGSSLMODE: "verify-full",
      }),
    }),
    expect.any(Function),
  );
  expect(JSON.stringify(exec.mock.calls[0]?.[1])).not.toContain(url);
  expect(JSON.stringify(exec.mock.calls[0]?.[2])).not.toContain(
    "not-for-postgres",
  );
  await expect(
    dumpDatabase("invalid URL with private data", "/tmp/test.dump", signal),
  ).rejects.toThrow(/^Database dump failed$/);
});

test("restore requires an explicit destination and checks it within the restore transaction", async () => {
  ok();
  vi.stubEnv("PGHOST", undefined);
  await expect(restoreDatabase("sample.dump")).rejects.toThrow("Set PGHOST");
  vi.stubEnv("PGHOST", "restore-target");
  vi.stubEnv("PGDATABASE", "empty");
  vi.stubEnv("PGUSER", "test-role");
  await restoreDatabase("sample.dump");
  expect(exec.mock.calls[0]?.[0]).toBe("pg_restore");
  expect(exec.mock.calls[1]?.[0]).toBe("psql");
  expect(exec.mock.calls[1]?.[1]).toEqual(
    expect.arrayContaining([
      "--single-transaction",
      "--set=ON_ERROR_STOP=1",
      expect.stringContaining("Studio restore requires an empty database"),
    ]),
  );
  exec.mockImplementationOnce((_name, _args, _options, callback) => {
    (callback as (error: Error) => void)(new Error("private output"));
    return {} as ReturnType<typeof execFile>;
  });
  await expect(restoreDatabase("sample.dump")).rejects.toThrow(
    /^Database restore failed$/,
  );
});
