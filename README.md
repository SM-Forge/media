# media — SM-Forge-Media studio

A single-user studio that turns a topic into a vertical short video, through a
fixed pipeline with optional approval gates. Docs: [docs/SPEC.md](docs/SPEC.md)
(human summary), [docs/PRD.md](docs/PRD.md), [docs/TRD.md](docs/TRD.md),
[docs/ROADMAP.md](docs/ROADMAP.md) (handover block). Tasks are GitHub Issues.

## Layout (npm workspaces, TRD §3)

| Workspace         | Package         | What                                                                     |
| ----------------- | --------------- | ------------------------------------------------------------------------ |
| `apps/studio`     | `@media/studio` | Fastify API + React web UI (service `media-studio`)                      |
| `apps/worker`     | `@media/worker` | Pulls jobs from the Studio; agents, voice, render (image `media-worker`) |
| `packages/schema` | `@media/schema` | Zod schemas shared by everything                                         |
| `packages/agents` | `@media/agents` | AgentRunner and the `claude` / `codex` CLI adapters                      |
| `packages/scenes` | `@media/scenes` | Remotion scene library                                                   |

Boundaries are enforced by ESLint: packages never import apps, the worker never
imports the Studio, nothing imports `spikes/`.

## Commands

From the root (all workspaces) or inside one workspace:
`npm run lint` · `npm run typecheck` · `npm test` · `npm run build`.
Root only: `npm run format:check`, `npm run test:coverage`.
