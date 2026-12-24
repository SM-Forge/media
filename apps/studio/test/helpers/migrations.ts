import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MIGRATIONS_FOLDER } from "../../src/db/migrate.js";

/** A copy of the migrations folder that stops at `last`. */
export function migrationsUpTo(last: number): string {
  const tmp = mkdtempSync(join(tmpdir(), "drizzle-upto-"));
  cpSync(MIGRATIONS_FOLDER, tmp, { recursive: true });
  const journal = join(tmp, "meta/_journal.json");
  const parsed = JSON.parse(readFileSync(journal, "utf8")) as {
    entries: { idx: number }[];
  };
  parsed.entries = parsed.entries.filter((e) => e.idx <= last);
  writeFileSync(journal, JSON.stringify(parsed));
  return tmp;
}
