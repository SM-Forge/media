# ADR-M12 (0012) — Real project logos from Simple Icons

- **Status:** Accepted (V1-29c, 2026-12-23; the owner chose real logos on #116)
- **Requirements:** PRD FR-SB-2, QR-1; TRD §2, §4.4, TC-7, TC-8

## Context

The owner reviewed the 5 mock videos (#42): "the images shown are not real
world ones, especially the terminal and the logos". The scene library drew
its own outline icons, Git's included. Videos about developer tools name
real tools, and viewers recognise them by their logos.

The owner chose real logos (2026-12-23, #116). The trademarks belong to their
projects; a video uses a logo only to name the tool it talks about.

## Decision

- **`simple-icons`** (CC0-1.0), pinned, in `packages/scenes`. Each icon is
  data: a title, one 24 × 24 SVG path and the brand colour. Nothing is
  fetched at render time.
- **A curated list** (`packages/scenes/src/logos.ts`, about 55 developer
  tools) keeps the agent's catalogue short, and gives the bundles only the
  logos they import. The package has `sideEffects: false`, so the Studio's
  and the renderer's bundles drop the rest.
- **`logo-callout@1`** draws a logo in its brand colour. When that colour
  would not show on the channel's card (WCAG contrast below 2, such as
  GitHub's black on a dark card), it uses the channel's text colour instead.
  `icon-callout@1` stays for generic icons.

## Consequences

- One new runtime dependency, data only: no code runs from it. In Node, the
  worker loads its full index when it builds the catalogue (about 30 ms and
  18 MB of heap, measured).
- A new logo means a new entry in the list, and a new scene version if the
  list shrinks (old storyboards must still render).
- Brand rules: some projects ask that their logo is not altered. The scene
  only scales a logo and, for contrast, may change its colour. If a brand
  objects to the recolouring, that brand drops out of the list.

## Rejected

- **Copying the SVG paths into the repo:** that is allowed under CC0, but
  the copies would never get the upstream fixes or Renovate's updates.
- **Fetching logos at render time:** that would make renders depend on the
  network, which the worker never does during a job.
