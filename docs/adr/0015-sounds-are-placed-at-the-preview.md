# ADR-M15 (0015) — The sound effects are placed at the preview and mixed by the final

- **Status:** Accepted (2026-12-25, the step 5 design, approved by the owner; applied in V12-31)
- **Requirements:** PRD FR-SD-1 to FR-SD-3; TRD §6, §7; builds on ADR-M10

## Context

A sound effect belongs to a word or to something that moves, so it can only be
placed when the voice is recorded and the scenes have their real times. The
owner must hear it before the video is rendered, and change it. Until now the
preview was a gate with no job: the browser composed the storyboard and the
voice.

The subjects of future videos are unknown, so no list of "the right sounds"
can be written in advance. A search by a listening model alone is not enough:
in the owner's tests of 2026-12-25, its score did not tell a sound that fits
from one that almost does.

## Decision

- `preview` becomes a step **with a job**. The steps and their order do not
  change (FR-PL-1). Its output names the versions to compose, as before, and
  the placed sounds: for each, up to three recordings and the one that plays.
- **The agent decides what is heard, the library what is possible.** The
  agent describes the sounds without seeing the library, then chooses among
  the recordings the worker proposes, by ear and by title. No sound is a
  normal answer.
- **Movement follows rules.** Transitions and landings get their small sounds
  from a fixed code, with no agent.
- **One set of files, one set of gains.** Every file is cut to one reference
  level. The browser plays them one by one; the final renders the pictures
  without sound and mixes the voice and the same files itself, with the same
  function for the level under the voice.
- A video is complete without effects: whatever fails gives a preview without
  them, that says so. Only a usage limit pauses the step.

## Alternatives

- **In the storyboard step.** The voice does not exist yet; a sound planned on
  a guess falls beside its word.
- **A new step.** One more gate for the owner, for something they judge while
  they watch the preview.
- **One mixed audio file for the preview.** The exact sound of the final, but a
  swap of one sound would need the worker again.
- **Remotion renders the sound too.** It gives no limiter and no loudness
  target, so the file would be mixed a second time anyway.

## Consequences

- The preview comes 30 to 60 s after the voice, and uses 2 or 3 short agent
  runs. With no worker it waits, as the other steps do.
- The browser cannot limit the sum of its sounds: its preview is the mix
  before the last gain. The levels leave room for it.
- The library lives on the worker and is installed by hand; its licence does
  not let it travel in an image.
