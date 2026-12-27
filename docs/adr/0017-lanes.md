# ADR-M17 (0017) — Lanes: voice, AI and render work side by side

- **Status:** Accepted (V12-61; the owner approved step S5 on 2026-12-26)
- **Requirements:** TRD §4.2, §6, §7; NFR-3, NFR-4; ADR-M2, ADR-M6, ADR-M13

## Context

The worker did one job at a time, whatever its kind. A voice waited for the
storyboard of another video, and a render for both, though they need different
things: an agent's time, the GPU, the processor.

## Decision

- **Three lanes:** `ai` (research, script, storyboard, preview, publish pack,
  trends, style), `voice` (voice, voice tests), `render` (final and pictures drawn ahead). The worker runs
  one claim loop per place: 3, 1 and 1 by default. `ai` had 2 until V12-72:
  three videos made together took 36.8 min, and one storyboard waited 14 min
  while another video's drawings held both places. `WORKER_AI_PLACES=2` goes back.
- **One queue, filtered at the claim.** The Studio writes on each waiting job what
  it is, `kind/channel`, in pg-boss's `group_id`, works out which of these may not
  start now (`barred`), and pg-boss fetches the first of the others
  (`ignoreGroups`). The order stays the queue's.
- **Claims choose one after the other,** under a lock of Postgres that lasts as
  long as that transaction. Two loops at the same moment see each other's choice.
- **One script, one storyboard and one preview at a time in a channel,** because
  each reads the channel's last videos when it starts. Other jobs pass.
- **When every agent is limited, the AI lane waits as one.** This is read from the
  jobs that wait for a reset, and stored nowhere, so it cannot stay behind.
- **A lane has its own address,** `POST /api/worker/lanes/:lane/claim`. An older
  Studio answers `404` and hands out nothing; the worker then does one job at a
  time, of any kind, and asks again after each.
- **Pictures drawn ahead (V12-64)** have the last place in the queue. They
  wait for finals and for an active voice or voice test because drawing and
  speaking together slow both down. A voice can still start while pictures
  are being drawn. Only one render job can use the store at a time.
- **An update waits for all loops.** The first loop that sees it ends the open
  long-polls of the others, and none claims again.
- **The way back:** `WORKER_LANES=off` is the single loop of before.

## Alternatives

- **A queue per lane.** Every call by job id would need the job's queue, the jobs
  already waiting would have to move, and an older worker, which takes any job,
  would need the order across three queues.
- **pg-boss's `groupConcurrency`.** It has one group per job, so not a lane and a
  channel. It also counts after it claimed and gives the excess back: two that race
  can both give back. It knows no group of the jobs already queued.
- **The lane as a field of the claim.** An older Studio drops fields it does not
  know, and would give each loop a job of any kind. An answer that says
  "I know lanes" comes after the job was handed out, and is out of date after a
  rollback.
- **A stored "agents are limited" until a time.** One more thing to clear when the
  owner stops the job, or changes the agents.

## Consequences

- Two jobs share the worker's disk, its GPU and its logins. What only one may use
  at a time has a line (`inLine`): the sound library, the stills of a storyboard.
  The voice and the render lanes have one place at most: one model fits the GPU,
  and the store of drawn scenes serves one final.
- An update waits for the longest job at work, while the other lanes stand still.
- A claim that is cut in the milliseconds after its job was taken loses that
  attempt: the job comes back after 2 minutes without a heartbeat. So it was
  when the worker stopped before.
- `group_id` is written with SQL on pg-boss's table, as `isAttempt` reads it: look
  at both when pg-boss gets a new major version.
