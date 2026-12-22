# ADR-M3 (0003) — Storyboards are data, scenes are versioned code

- **Status:** Accepted (2026-12-22)
- **Requirements:** PRD FR-SB-1, FR-SB-2, FR-LIB-4; TRD §4.3, §4.4

## Context

Agents could write Remotion code for every video, but generated code is hard
to validate, slow to review and can break silently. Visual quality has to be
consistent across a channel's videos.

## Decision

- A video is described by a **Storyboard**: JSON validated by Zod, a timed list
  of `key@version` scene references with props, captions and audio.
- **Scenes** are parametrised Remotion components in `packages/scenes`, each
  with a `propsSchema`, duration bounds and a description. They are code,
  reviewed in PRs, and versioned; a published version never changes.
- Agents see only the scene catalogue (key, description, props as JSON
  Schema), never the source.
- During a video run, agents MUST NOT generate scene code. When nothing fits,
  they use the closest scene and file a **scene request**, which becomes a
  normal code task.

## Alternatives

- **Agent-written Remotion code per video:** most flexible, least reliable;
  no stable quality, no reuse.
- **A template engine (fixed layouts with text slots):** reliable but too
  rigid for motion graphics.

## Consequences

- Old videos re-render identically because storyboards pin scene versions.
- The library's breadth limits what a video can show; scene requests are the
  growth path.
- Contract and snapshot tests per scene (TS-2, TS-3) are mandatory.
