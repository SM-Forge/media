# ADR-M24 — The Autopilot: a mode and what the owner changed, and a log of kinds

- **Status:** Accepted (V14-1)
- **Requirements:** FR-AP-1 to FR-AP-4, NFR-5

## Context

A channel that runs itself (#395) needs settings that nine more tasks read, and a log
that says why each thing happened. Several of those tasks are built side by side.

## Decision

- **Stored: the mode and the differences.** `autopilot_channel` holds `switched_on`, `mode`
  and `changes`. What applies is the defaults, then the mode's preset, then the changes
  (`autopilotSettings`). A value put back to the preset is no change any more. No row: off.
- **A new mode puts back what a mode presets** (nine settings) and keeps the others, as in
  the approved prototype. So the same mode, sent again, is the way back. Off keeps the mode.
- **One place for each setting.** What the channel has already is not stored again:

  | In the prototype                                     | Where it is                                                                                                                    |
  | ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
  | Where it looks                                       | `channel.topic_sources`                                                                                                        |
  | Posting days and hour, time zone                     | `channel_posting.hours`, `time_zone`                                                                                           |
  | It tells you … before; when the hour was missed      | `channel_posting.notice_hours`, `late_hours`                                                                                   |
  | Works first; when it is used up                      | `channel.agent_order`: the first one works first; two of them: take the other one, then wait; one alone: wait until it is back |
  | A finished video (yes, stop, nothing)                | `before` of the Autopilot, as a mode presets it. `channel_posting.before` stays for a channel whose Autopilot is off           |
  | At most a day, share of the AI's week (all channels) | `autopilot`, one row                                                                                                           |

- **Guardrails are names in the code** (`AUTOPILOT_GUARDRAILS`), never values. Every
  request is a closed object, so one that names a guardrail is refused (422). A sensitive topic
  can be asked about or left out; there is no third value. The daily maximum has a range
  that the database checks too.
- **A stored value that does not fit** (another version wrote it) falls back to what "Ask
  me" does, or to the default: never to something that asks the owner less.
- **The log is a kind and typed details.** The words are made when it is read, only in
  `packages/schema/src/autopilot/decisions/`, one file per theme. `logDecision` takes a
  transaction and nothing else, so a decision and its line are stored together or not at
  all. Nothing updates or deletes a line; it goes with its channel. A deleted video leaves its
  line, with the title of then. Pages go by `id`, newest first.
- **Locks.** The video, the channel's `channel_posting` row, posts, `settings`, then the
  channel's `autopilot_channel` row (`lockAutopilot`), then the one row of `autopilot`
  (`lockAutopilotForAll`), then the queue. `lockAutopilot` holds the channel's row (`key
share`) before its own, as the deletion of a channel does, since a line in the log needs it too.
  `autopilot` is a row of its own and not a column of `settings`: a start that counts against
  the daily maximum locks it, and must not hold up a post.

- **Starting:** nothing begins for the Autopilot but through `startByItself` ([ADR-M25](0025-one-stop-and-one-start.md)).

## Alternatives

- **A column for each setting:** it cannot tell "the owner chose this" from "it was so
  then", and each new setting needs a migration.
- **The `event` table for the log:** its lines go with a video, have no reason, and feed
  the notifications.
- **The words stored:** a better sentence, or another language, would never reach old lines.

## Consequences

- A better default or preset holds at once for whoever did not change it.
- The kinds of #397 to #405 are there as a start. A task may change one as long as nothing
  writes it; from then on a field is only added, and optional.
- The log has no limit. A task that runs every minute writes when a decision changes, not
  at every look.
- Whoever acts still looks at `archived_at` and `sample`, as posting does.
- The version before works on the new database: three new tables.
