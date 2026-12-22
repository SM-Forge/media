# ADR-M8 (0008) — One mono-repo with enforced boundaries

- **Status:** Accepted (2026-12-22)
- **Requirements:** TRD §3; platform `naming.md` (mono-repo rows)

## Context

The Studio, the worker and three shared packages change together, especially
early on. The platform defaults to one repo per service, but allows a
mono-repo per project.

## Decision

- One public mono-repo `SM-Forge/media` with npm workspaces: `apps/studio`,
  `apps/worker`, `packages/schema`, `packages/agents`, `packages/scenes`.
- Boundaries are enforced by ESLint `no-restricted-imports` and tested:
  packages never import apps, the worker never imports the Studio, nothing
  imports `spikes/`.
- CI builds one image per changed service; tags are per service
  (`media-studio/vX.Y.Z`, `media-worker/vX.Y.Z`).
- **Split triggers** (revisit this ADR when one happens): a part needs a
  different visibility (for example private paid features), gets its own owner
  or team, or becomes its own product. Extraction uses `git filter-repo`, made
  cheap by the enforced boundaries.

## Alternatives

- **One repo per service:** cross-cutting changes (schema + Studio + worker)
  need several coordinated PRs and version bumps.
- **Turborepo or Nx:** only needed when CI exceeds 10 minutes.

## Consequences

- One lockfile at the root, so CI verifies the whole repo once and builds
  images per changed service (R0-03).
- Each workspace has its own `AGENTS.md`; an agent works inside one folder per
  task unless the task says otherwise.
