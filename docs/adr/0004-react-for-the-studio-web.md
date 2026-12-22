# ADR-M4 (0004) — React over Angular for the Studio web UI

- **Status:** Accepted (2026-12-22)
- **Requirements:** PRD FR-RD-1; TRD §2

## Context

The owner leans towards Angular for code quality. The preview step must play
the storyboard in the browser with `@remotion/player` (FR-RD-1: no server-side
preview render), and the scenes themselves are React components.

## Decision

The Studio web UI uses **React**, Vite, TanStack Router and TanStack Query,
served as static assets by the Studio's Fastify server. Code quality comes from
TypeScript strict mode, ESLint and the same tests as the rest of the repo.

## Alternatives

- **Angular with a React island for the player:** two frameworks, two
  toolchains, and the scenes would still be React.
- **Angular with server-rendered previews:** violates FR-RD-1 and TC-6 (no
  rendering in the Studio).

## Consequences

- One UI framework for the Studio and the scenes; the preview uses the exact
  components the final render uses.
- No Angular-specific structure; conventions are enforced by lint and review.
