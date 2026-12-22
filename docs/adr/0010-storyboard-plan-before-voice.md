# ADR-M10 (0010) — The storyboard step plans against the script; the voice sets the times

- **Status:** Proposed (2026-12-22, delivery lead, applied in V1-16); the owner may revisit
- **Requirements:** PRD FR-PL-1, FR-SB-1, FR-SB-2, FR-VO-5; TRD §4.3, §7

## Context

The pipeline runs `storyboard` before `voice` (FR-PL-1), but the TRD §4.3
Storyboard holds what only the voice produces: the audio asset, its
duration, and the caption words with their timings. Its invariants
(scenes contiguous up to the audio's end, captions inside the audio) cannot
hold before the voice exists.

## Decision

- The storyboard step outputs a **plan** (`StoryboardOutput` in
  `packages/schema/src/plan.ts`): the channel, language and caption style,
  and the scenes in order. Each scene names the **script section** it is
  shown during, an **estimated duration**, and its props. It also outputs
  the **scene requests** (FR-SB-2) and a rationale.
- Plan rules: every scene exists in the library, lasts within its bounds,
  and gets valid props; scenes follow the sections in order and cover each
  one; a scene request's closest scene is used in its section. The worker
  checks every rule, since it has the scene library. The Studio checks
  everything except the catalogue, because its server does not load the
  scene code.
- The §4.3 **Storyboard is composed** from the approved plan and the
  approved voice, at preview (V1-19) and final render (V1-20):
  - the audio is the voice's asset;
  - the captions are its words;
  - each section's span is found in the word timings;
  - the section's scenes share that span in proportion to their estimates.
    The full §4.3 invariants are checked on the composed Storyboard, and any
    issue shows at the preview gate.
- Applied in V1-19 (`composeStoryboard` in `packages/schema/src/compose.ts`):
  - a section starts at its first word (counted, since the captions are the
    script's words; the first section starts at 0) and ends where the next
    one starts, or with the take;
  - after the proportional share, durations are fitted to each scene's
    bounds (scenes outside them are pinned, the rest share what is left),
    and the last scene ends exactly with the take;
  - the composition runs in the browser at the preview gate, from the
    storyboard and voice versions the preview step names; the storyboard
    step's input supplies the script.

## Alternatives

- **Voice before storyboard:** exact timings from the start, but it changes
  the fixed step order of FR-PL-1.
- **A storyboard with a placeholder audio and estimated times:** satisfies
  the schema in form only; a fake asset id and timings that will be wrong.
- **The agent re-times the storyboard after the voice:** a second agent run
  for arithmetic that code does exactly.

## Consequences

- The storyboard step can run, and be reviewed, before any audio exists.
- Composition is deterministic code with tests. The scene bounds are
  checked twice: on the estimates, and again on the real times.
- A scene whose real span falls outside its bounds shows at the preview
  gate; the owner then edits or regenerates the plan.
