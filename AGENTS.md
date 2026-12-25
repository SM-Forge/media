# AGENTS.md — SM-Forge/media

Rules for every AI agent (Claude Code, Codex) working in this repo. The owner
is the product owner, Mustapha (`@Mustapha-Smail`). Agents never act as the
owner.

## Read first

1. [docs/ROADMAP.md](docs/ROADMAP.md): rules, **handover block** (your state),
   checkpoints. After a context reset, re-read it and the open issues.
2. [docs/PRD.md](docs/PRD.md) (what, requirement IDs) and
   [docs/TRD.md](docs/TRD.md) (how). They are authoritative;
   [docs/SPEC.md](docs/SPEC.md) is the owner's human summary.
3. The `AGENTS.md` of the workspace you work in (`apps/*`, `packages/*`).
4. Platform rules: `platform/.../rulebook/rules.md` and `naming.md` (TRD TC-1).

## Hard constraints (TRD §1; breaking one needs an ADR)

- **Public repo (TC-2):** never commit secrets, IPs, e-mail addresses, `.env`
  files, voice samples, scripts, renders, brand kits or third-party videos.
- **Secrets:** never in chat, Git, logs or prompts. Never ask for a secret
  value; read what you need from Infisical without printing it.
- **AI (TC-5, PRD C-AI):** only the `claude` and `codex` CLIs, only through
  `AgentRunner` (`packages/agents`). No LLM API keys or SDKs. No paid services.
- **Worker (TC-3, TC-4):** no inbound connections, no Postgres access, no R2
  credentials; everything goes through the Studio API.
- **Studio (TC-6):** ≤ 384Mi; no rendering, transcoding or inference; never
  proxies media bytes (presigned URLs only).
- **Dependencies (TC-7):** only the TRD §2 stack. A new direct dependency needs
  a justification in its PR, and an ADR if it matters at runtime.
- **Licences (TC-8):** voice/TTS/lip-sync models must allow commercial use.
- **The native worker runs only as `media-worker`** under launchd (V1-26b,
  T6; AR-2 closed, TRD §10.2). Never run a worker in the owner's account. Live
  web access stays this narrow: research agents may fetch and search the web,
  with no shell or write tool; worker code may fetch a channel's public trend
  sources (V11-01), and the agent that scores them gets no tools; worker code
  may also open the public pages the research names and download images and
  videos from them (V12-22), within the owner's limits of 2026-12-24: public
  addresses only, never a private network; images, videos and page pictures
  only, with a size limit; a fresh, empty browser each time, with no account;
  worker code may also search Wikimedia Commons for a sound effect its library
  lacks, and download it (V12-33): public addresses only, no account, sound
  files only, with a size limit, and only under a licence the source itself
  states and that allows commercial use without share-alike (public domain,
  CC0, CC BY). One the owner does not approve is deleted.
  Everything else processes trusted inputs only. Until CP-1, use the stand-ins: MinIO,
  dev defaults, stock voices, the sandbox channel, recorded fixtures.

## How work flows

- One task = one issue = one branch `task/<ID>-<slug>` = one PR titled
  `[<ID>] …` with `Closes #<n>`, the PR template filled in.
- Never start a task whose blockers are open, or one labelled `owner-action`.
  A task bigger than one PR is split first (`V1-06a`, `V1-06b`).
- Commits: Conventional Commits. **Every commit ends with a
  `Co-Authored-By:` trailer naming the model that wrote it**, for Claude and
  for Codex alike, for example
  `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>` or
  `Co-Authored-By: Codex (<model>) <noreply@openai.com>`.
- Cite requirement IDs (`FR-*`, `TC-*`, `NFR-*`) in commits, PRs and tests.
- Where the docs leave a technical choice open, decide it, and record it in the
  PR, or in an ADR (`docs/adr/`) if it is a decision. Never decide a ❓ OWNER
  item that has no documented default.

## Definition of done

- Every "Done when" box of the issue is ticked, each with its proof (a test,
  a command, a link).
- `npm run lint && npm run format:check && npm run typecheck &&
npm run test:coverage && npm run build` pass locally; CI is green.
  Never weaken a check, a quality gate, isolation or a test to get green.
- Tests prove the behaviour (TRD §14); `src/domain` keeps 100 % branch
  coverage (TS-1); CI never calls a real CLI (TS-4).
- The ROADMAP.md handover block is updated.

## Merge policy (CP-0, 2026-12-22)

An agent merges its own PR once CI is green and every "Done when" box is
ticked. **Exception, guardrail changes:** `.github/workflows/`, any
`AGENTS.md`, `CLAUDE.md`, `.claude/settings.json`, `CODEOWNERS` and branch
protection. Open the PR, label it `owner-action`, and continue with other
work; the owner reviews and merges it.

## Release and rollback

Platform `release-flow.md`. Tags are per service: `media-studio/vX.Y.Z`,
`media-worker/vX.Y.Z` (TRD §10.4). Database migrations stay backward
compatible for one release (expand → migrate → contract).

## Bugs and lessons

A bug introduced by an agent becomes an issue labelled `ai-regression`. A
lesson that should change agent behaviour becomes a rule in this file (through
a guardrail PR).
