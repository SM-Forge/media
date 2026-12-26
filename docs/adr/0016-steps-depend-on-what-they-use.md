# ADR-M16 (0016) — Steps depend on what they use

- **Status:** Accepted (V12-54; the owner agreed on 2026-12-26 to change FR-PL-1
  and FR-PL-6)

## Context

The eight steps ran in one line, and a new approved version made every step after
it again. An edit of the storyboard had the voice spoken again, about 4 minutes,
though the voice reads only the script. The line said when a step runs, not what
it is made from.

## Decision

- **Two tables say it, as data.** `STEP_NEEDS`: the steps to be approved before
  one starts. `STEP_USES`: the parts of its input that come from other steps. The
  storyboard and the voice both need only the script.
- **Stale means "to be checked".** A new version makes the steps that need it
  stale. When the video reaches one again, what it was made from is compared with
  what it would be made from now. The same: approved again, same version, no job.
- **The input saved with each version is the record.** Every version already holds
  it, so videos from before can be compared too, and an edit by hand, which keeps
  the input it was made from, survives.
- **When in doubt, made again:** never approved, an older format, files that are
  gone or go within a day, an open comment it was not given.
- **Settings are left out.** The channel's settings, version numbers, comments and
  the memory of other videos started no redo before, and start none now. A test
  fails when a new part of an input is in neither list.

## Alternatives

- **Only the order, no comparison** (the voice beside the storyboard). Simple, but
  a storyboard edit that changes no scene would still render the film again.
- **A hash of the uses on each version.** Smaller to compare, but videos from
  before have none, and it would not say what differs.
- **Comparing the outputs of the earlier steps.** An edit of a script's rationale
  would have the voice spoken again.

## Consequences

- Two steps of a video can be active, or wait for the owner, at the same time. The
  pages still show one: the one that waits goes first.
- A kept version may name older versions of other steps (a preview its
  storyboard). What it shows is the same, as that is what was compared.
- The storyboard, the preview, the final and the pack use the whole script: a new
  word in its rationale redoes them. Comparing less would need proof that no
  prompt reads it.
- A channel that gets an avatar later keeps a take without mouth shapes: the
  avatar is a setting. The lips then follow the words (`cuesFromWords`) until the
  owner has the voice spoken again.
- The pack is usually made again: approving it finishes the video, so it is
  seldom approved when it goes stale.
