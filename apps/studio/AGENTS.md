# AGENTS.md — apps/studio (`@media/studio`, service `media-studio`)

**Scope:** the Fastify API (`src/api/`), the React web UI (`src/web/`) and the
pure domain logic (`src/domain/`: state machine, mode resolution, TTL rules).
Root rules apply: [../../AGENTS.md](../../AGENTS.md).

**Commands:** `npm run dev` · `npm test` · `npm run lint` · `npm run typecheck`
· `npm run build` (from this folder, or the root for everything).

**Invariants:**

- TC-6: ≤ 256Mi request / 384Mi limit. No rendering, transcoding or
  inference here. Never proxy media bytes; hand out presigned URLs (≤ 15 min).
- NFR-6: every `/api/**` route except `/health` goes through
  `src/api/auth.ts` (a no-op in v1). Never scatter auth checks.
- `src/domain` is pure (no I/O) and keeps 100 % branch coverage (TS-1).
- Only the Studio talks to Postgres and holds storage credentials (TC-4).
- Logs are JSON on stdout; never log secrets, prompts, presigned URLs or voice
  data (NFR-5).
- Never import `apps/worker` or `spikes/` (lint-enforced).

**Pages (rules in [docs/DESIGN.md](../../docs/DESIGN.md), binding):**

- Before any change of `src/web`: read DESIGN.md, part 3. Claude Code has it as the skill `studio-ui`.
- Content first: side panels fold, rows of buttons wrap, titles never vanish. Write `minmax(0, 1fr)`, never `1fr`.
- Use the parts there are (`PageHead`, `Sheet`, `Segmented`, `QueryState`) and the colour tokens. No copies, no colour values.
- `npm run check:css -w @media/studio` and the layout test (`test/layout/layout.test.ts`) stay clean. The lists of old
  faults may only get shorter, and never get a new line to make CI green.
- The PR names the sizes and states you looked at, and those you did not.
