import { describe, expect, inject, test } from "vitest";
import { sql } from "drizzle-orm";
import { connect } from "../src/db/client.js";

describe("database client (Postgres 17)", () => {
  test("connects, pings and runs a query through Drizzle", async () => {
    const db = connect(inject("databaseUrl"));
    try {
      await db.ping();
      const rows = await db.db.execute<{ v: string }>(
        sql`select current_setting('server_version_num') as v`,
      );
      expect(Number(rows.rows[0]?.v)).toBeGreaterThanOrEqual(170000);
    } finally {
      await db.close();
    }
  });
  test("ping fails when the database is unreachable", async () => {
    const db = connect("postgres://nobody:none@127.0.0.1:1/none");
    try {
      await expect(db.ping()).rejects.toThrow();
      expect(() =>
        db.pool.emit("error", new Error("idle client lost")),
      ).not.toThrow();
    } finally {
      await db.close();
    }
  });
});
