import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);

// The image puts these tools on PATH. Pass only libpq options and the private
// library path, so the child does not inherit the Studio's other secrets.
const toolEnv = () => ({
  PATH: process.env.PATH,
  LD_LIBRARY_PATH: process.env.PG_CLIENT_LIB,
  PGCONNECT_TIMEOUT: "10",
});

export async function inBackupDirectory<T>(
  use: (directory: string) => Promise<T>,
): Promise<T> {
  const directory = await mkdtemp(join(tmpdir(), "studio-backup-"));
  try {
    return await use(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

export async function dumpDatabase(
  databaseUrl: string,
  file: string,
  signal: AbortSignal,
): Promise<void> {
  try {
    const url = new URL(databaseUrl);
    const option = (name: string) => url.searchParams.get(name) ?? undefined;
    await exec(
      "pg_dump",
      [
        "--format=custom",
        "--no-password",
        "--lock-wait-timeout=10000",
        "--file",
        file,
      ],
      {
        env: {
          ...toolEnv(),
          PGHOST: url.hostname.startsWith("[")
            ? url.hostname.slice(1, -1)
            : url.hostname,
          PGPORT: url.port,
          PGUSER: decodeURIComponent(url.username),
          PGPASSWORD: decodeURIComponent(url.password),
          PGDATABASE: decodeURIComponent(url.pathname.slice(1)),
          PGSSLMODE:
            option("sslmode") ??
            (option("ssl") === "true" ? "require" : "disable"),
          PGSSLROOTCERT: option("sslrootcert"),
          PGSSLCERT: option("sslcert"),
          PGSSLKEY: option("sslkey"),
          PGOPTIONS: option("options"),
        },
        maxBuffer: 64 * 1024,
        signal,
      },
    );
  } catch {
    // libpq diagnostics may include connection details and database content.
    throw new Error("Database dump failed");
  }
}

const NOT_EMPTY = "Studio restore requires an empty database";
const CHECK_EMPTY = `
  SELECT pg_advisory_xact_lock(344, 1);
  DO $$
  BEGIN
    IF EXISTS (
      SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
    ) THEN
      RAISE EXCEPTION '${NOT_EMPTY}';
    END IF;
  END $$;
`;

const STOP_POSTING = `
  DO $$ BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'settings' AND column_name = 'posting_stopped') THEN
      INSERT INTO public.settings (id, posting_stopped) VALUES (1, true)
        ON CONFLICT (id) DO UPDATE SET posting_stopped = true;
    END IF;
    -- A backup made during the Stop for everything: posting stays stopped after that ends too.
    IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'settings' AND column_name = 'posting_stopped_alone') THEN
      UPDATE public.settings SET posting_stopped_alone = stopped_at IS NOT NULL;
    END IF;
  END $$;
`;

export async function restoreDatabase(file: string | undefined): Promise<void> {
  const {
    PGHOST,
    PGPORT,
    PGDATABASE,
    PGUSER,
    PGPASSWORD,
    PGSSLMODE,
    PGSSLROOTCERT,
    PGSSLCERT,
    PGSSLKEY,
  } = process.env;
  if (!file || !PGHOST || !PGDATABASE || !PGUSER)
    throw new Error(
      "Set PGHOST, PGDATABASE and PGUSER for the empty target and pass a dump file",
    );

  // Finish generating SQL before letting psql open a transaction. The target
  // check and all restored statements then run together or roll back together.
  await inBackupDirectory(async (directory) => {
    const sql = join(directory, "restore.sql");
    let failure: string;
    try {
      await exec(
        "pg_restore",
        ["--no-owner", "--no-privileges", "--file", sql, resolve(file)],
        { env: toolEnv(), maxBuffer: 64 * 1024 },
      );
      const env = {
        ...toolEnv(),
        PGHOST,
        PGPORT,
        PGDATABASE,
        PGUSER,
        PGPASSWORD,
        PGSSLMODE,
        PGSSLROOTCERT,
        PGSSLCERT,
        PGSSLKEY,
      };
      await exec(
        "psql",
        [
          "--no-psqlrc",
          "--no-password",
          "--quiet",
          "--single-transaction",
          "--set=ON_ERROR_STOP=1",
          "--command",
          CHECK_EMPTY,
          "--file",
          sql,
          // The backup does not know what went out after it (FR-PO-6): nothing
          // goes out before the owner has looked and switches posting on again.
          "--command",
          STOP_POSTING,
        ],
        { env, maxBuffer: 64 * 1024 },
      );
      return;
    } catch (error) {
      const stderr = (error as { stderr?: string }).stderr;
      failure = stderr?.includes(NOT_EMPTY)
        ? NOT_EMPTY
        : "Database restore failed";
    }
    // Keep connection diagnostics and any restored data out of the error.
    throw new Error(failure);
  });
}
