# ADR-M18 — Run database backups in the Studio

- **Status:** Accepted (V12-90)
- **Requirements:** FR-BK-1, FR-BK-2, TC-4, TC-6, NFR-5.

The Studio schedules the backup through pg-boss and checks immediately on
startup. The Studio already has the database and bucket credentials. A
separate service would need both credentials and its own startup and
scheduling logic.

The runtime image contains the PostgreSQL 17 clients and their libraries.
The Studio runs one compressed dump at a time, writes it to a private
temporary directory, and streams it to object storage with a known length.
The dump is removed from temporary storage after each attempt. The name
records when the dump began and its expected length. A size check identifies
usable copies, including after a restart. An advisory lock coordinates
startup and scheduled runs. The existing activity table records the watch
and Telegram alert state, including during bucket outages.

The archive holds the database schema and rows. Object storage holds the
files the database refers to, each with its existing retention period. The restore uses PostgreSQL's native tools and runs in a
transaction against a fresh database. See [TRD §9](../TRD.md#database-backups-fr-bk-1-fr-bk-2)
for the command.
