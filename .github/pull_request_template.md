Closes #<issue>

## What

<!-- One short paragraph: what changed and why. Cite requirement IDs (FR-*, TC-*, NFR-*). -->

## Done when

<!-- Copy the issue's "Done when" list; tick each box with its proof (test name, command, link). -->

- [ ] …
- [ ] CI green (TRD TS-5)

## Verification

- [ ] `npm run lint && npm run format:check && npm run typecheck && npm run test:coverage && npm run build` pass locally
- [ ] No secret, IP, e-mail, `.env`, voice sample, render, brand kit or third-party video added (TRD TC-2)
- [ ] New direct dependency? Justified below (TRD TC-7), plus an ADR if it matters at runtime
- [ ] Guardrail files touched (`.github/workflows/`, AGENTS.md, `.claude/settings.json`, CODEOWNERS)? Then label `owner-action` and wait for the owner's review
- [ ] Stand-ins used before CP-1 (MinIO, dev defaults, stock voices, sandbox channel, fixtures) are named below
- [ ] ROADMAP.md handover block updated

## Decisions and stand-ins

<!-- Technical choices made where the docs left them open; ADR links. -->
