# ADR-M19 (0019) — The thumbnail step ships in two releases

- **Status:** Accepted (V12-99; the owner agreed to the step on 2026-12-27)
- **Requirements:** FR-PL-1, FR-PL-3, FR-PL-6, FR-PP-1

## Context

A new kind of step is a new value of a Postgres enum and of strict schemas. A
Studio that does not know it cannot open a video that has it, so going back one
version after the step was used would break the lists.

## Decision

- **This release reads, the next one makes.** `THUMBNAIL_STEP` is the one switch.
  Off, the kind is in `ALL_STEP_KINDS` and not in `STEP_KINDS`, the list that the
  pipeline and the pages go through. A step found in the database is set aside:
  its video goes on with today's cover.
- **Set aside, but not taken for fresh.** A new script or storyboard makes it stale
  here too, so the next release checks it again.
- **The enums of the database follow the switch,** so turning it on also has
  `db:generate` write the migration. No migration is in this release.
- **A layout is a name, not an enum.** A stored option may have a layout that this
  version cannot draw. Its images are files, so the pages show it all the same.
- **Every option has its PNG and its JPEG.** Choosing another one then needs no job.
  The JPEG has a file kind of its own, as only `keep/` files outlive 60 days.
- **An option names what it uses:** facts and script lines word for word, scenes and
  pictures by id. Only a change of those, or of the video's tone, makes it out of
  date (`thumbnailFits`).
- **A plain title card is an output without an image.** The pack draws its cover as
  before.

## Alternatives

- **The migration now.** An unused enum value harms no older version. But it gains
  nothing either, as this release writes none, and it takes a migration number
  other work may need.
- **Showing the step when it is found.** Its gate could not do what it offers.
- **One JPEG, made after the choice.** Saves two small files, and costs a job and a
  wait for each choice.

## Consequences

- After going back, a waiting thumbnail is not shown, and its job stays in the queue
  until the next release takes it.
- The switch may not be turned on before a step has its input builder (a test fails),
  its worker and its page.
