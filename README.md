# service (TypeScript template)

Created from `SM-Forge/template-service-typescript`. Follow
[add-a-service](https://github.com/SM-Forge/platform/blob/main/plugins/platform-ops/skills/platform-ops/references/rulebook/add-a-service.md)
for the rest (the `-cd` repo, secrets, registration).

- `GET /health`, `GET /metrics`, port `PORT` (8080). Logs: JSON on stdout.
- `npm run dev` · `npm test` · `npm run lint` · `npm run build`
- CI: `pr.yml` (tests, coverage ≥ 70 %, SonarCloud, gitleaks, image build), `main.yml`
  (multi-arch image `sha-<short>`), `release.yml` (tag `vX.Y.Z` → staging).
- Image: distroless, non-root, read-only root filesystem friendly (`/tmp` is the only writable path).
