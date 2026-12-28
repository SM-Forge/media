# ADR-M30 — Autopilot replaces "Global auto"

- **Status:** Accepted (V14-8)
- **Requirements:** FR-PL-4, FR-AP-1, FR-AP-6

## Context

"Global auto" was one switch over everything: no step of any video waited for
the owner. The Autopilot says the same per channel, with a mode and settings
(ADR-M24). Two switches that both say "by itself" cannot be explained, and one
of them ignored what the owner had set on a channel or a video.

## Decision

The switch is gone from the pages, the help, the schema and the API. The mode of
a step is the video's own, else the channel's, else `manual`. The modes of a
channel's steps stay: they are for the videos the owner starts by hand.

**No video in work changes how it runs.** The switch was read at every step, so
taking it away would stop such a video at its next gate. If the switch is on,
migration 0044 writes `auto` for every step on each video that still has work: in
progress, or finished with a step being made again. One thing stays `manual`, as
it did under the switch: the final of a video set to start at an hour, if its own
mode said so. If the switch is off, nothing changes. New videos started by hand
follow the modes of their channel.

**The owner is told once.** The same migration writes one event, and that event
counts as a notification in the bell. It leads to the Autopilot. With the switch
off there is nothing to tell.

**Looking is not saving.** The page of a channel keeps a draft of the mode and
the settings. The week is planned for that draft by the planner itself
(ADR-M28), in a request that writes nothing. Saving sends the mode and all
settings together, so what is stored is what the week showed. Switching on is a
button on that week and saves the draft too.

**Undo takes back one decision.** The answer to a change of the mode, the settings
or the limits has the number of the line it wrote in the log (`decision`), from the same
transaction. Undo sends it (`undoes`), and is refused once a newer line changed the
same. Comparing values would miss a setting that was changed and changed back.

## Consequences

- The column `settings.global_auto` stays one more release, always `false`, so
  the previous version still starts on the migrated database. If the owner goes
  back to it and turns the switch on again, a later update does not carry that
  over: the migration has run.
- No channel is switched to the Autopilot because the switch was on. Finding
  topics and posting are more than the switch ever did, so the owner decides.
- An idea counts as sensitive until the daily search has checked it (FR-AP-7).
  The week says so, rather than calling it a sensitive topic.

## Alternatives

- Turning every channel to "Full auto" when the switch is on: it would find
  topics and post, which nobody asked for.
- Writing `auto` on the channels: it would change videos the owner starts later,
  and overwrite what they had set.
