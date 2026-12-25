# ADR-M14 (0014) — An agent's drawing is data that the scene library plays

- **Status:** Accepted (2026-12-25, option A of the step 4 design, approved by the owner; applied in V12-27)
- **Requirements:** PRD FR-SB-6; TRD §4.4, §7; builds on ADR-M3 and ADR-M10

## Context

Some lines have no photo, no clip and no page: the inside of a mechanism, a
moment nobody filmed. A fixed library of scenes cannot hold them, because
each one is about one subject. FR-SB-2 forbids scene code written during a
video run, and for a reason: code an agent wrote, from research it read on
the web, would run on the owner's Mac and in the Studio.

## Decision

- `drawing@1` is a scene of the library, tested and versioned like the
  others. Its props hold a **drawing**: an SVG, and lists of movements,
  loops, finishes, particles, words and camera stops. Every beat waits for a
  spoken word. `Drawing` in `packages/schema/src/drawing.ts` is the shape.
- **One reader.** `readSvg` turns the SVG into plain nodes and lets only
  listed elements and attributes through, each with its own check. No script,
  style, link, address or event handler exists for it. The player draws from
  those nodes, never from the text, so a drawing cannot run or fetch
  anything, whatever is stored.
- **`checkDrawing`** leaves out and names what breaks a rule: a number the
  script does not say, text too small for a phone, a movement of something
  that is not there or on a word that is not spoken, a ground of the other
  side.
- The storyboard plans a **brief** and the **scene that takes its place**.
  The worker then runs the agent twice: it draws, it sees twelve moments of
  its own drawing, and it corrects it once. What still misses the bar, or
  fails for any reason, gives its place to the planned scene.
- At most two in a video.

## Alternatives

- **Scene code written by the agent, in a sandbox.** Freer, but it has to run
  in the preview, in the browser of the owner, and in every later render.
- **Pictures from an image model.** A paid service, no movement on the words,
  and nothing to correct in detail.
- **More fixed scenes only.** Needed too (FR-SB-2's scene requests), but each
  one waits for a pull request.

## Consequences

- A drawing uses two long agent runs. A video that has one takes some minutes
  more, and more of the subscription's limits.
- New kinds of movement or finish are a change of the player and of the
  schema, reviewed like any code. A drawing keeps playing as it was: the
  player's published version does not change (ADR-M3).
- The checks do not judge whether a drawing is beautiful or true. The research
  goes into the prompt, and the owner still sees the preview.
