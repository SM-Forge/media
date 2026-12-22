import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import * as schema from "./schema.js";

export type Db = NodePgDatabase<typeof schema>;

export interface Database {
  db: Db;
  pool: pg.Pool;
  /** Cheap connectivity check for /ready. */
  ping(): Promise<void>;
  close(): Promise<void>;
}

export function connect(databaseUrl: string): Database {
  // Small pool: the Studio runs within 256Mi / 384Mi (TC-6).
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    max: 5,
    idleTimeoutMillis: 30_000,
  });
  // An idle client losing its connection must not crash the process; /ready reports it.
  pool.on("error", () => {});
  return {
    db: drizzle(pool, { schema }),
    pool,
    ping: async () => {
      await pool.query("select 1");
    },
    close: () => pool.end(),
  };
}
