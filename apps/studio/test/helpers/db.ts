import { randomBytes } from "node:crypto";
import { inject } from "vitest";
import pg from "pg";
import { connect, type Database } from "../../src/db/client.js";

/** Creates an empty database on the test server; `drop()` removes it. */
export async function freshDatabase(): Promise<{
  url: string;
  database: Database;
  drop: () => Promise<void>;
}> {
  const base = new URL(inject("databaseUrl"));
  const name = `t_${randomBytes(6).toString("hex")}`;
  const admin = new pg.Client({ connectionString: base.toString() });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();
  const url = new URL(base);
  url.pathname = `/${name}`;
  const database = connect(url.toString());
  return {
    url: url.toString(),
    database,
    drop: async () => {
      await database.close();
      const c = new pg.Client({ connectionString: base.toString() });
      await c.connect();
      await c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await c.end();
    },
  };
}
