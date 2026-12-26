# ADR-M13 (0013) — The native worker updates itself from `main`

- **Status:** Accepted (V12-12, 2026-12-24; approved by the owner)
- **Requirements:** TRD §10.2, §4.2; ADR-M9, ADR-M11

## Context

The native worker runs from its own checkout, as `media-worker`. A merged
change reached it only when the owner updated that checkout by hand, with
their password. The v1.2 tasks change the worker often, and its input schemas
are strict: a Studio newer than the worker makes jobs fail.

## Decision

- **Between two jobs** (since ADR-M17: before each claim, and it then lets every
  lane finish), the worker compares its commit with `main`
  (`git ls-remote`, every 2 minutes at most). When `main` moved, it stops;
  launchd starts it again.
- **At each start,** `launchd/start.sh` runs `launchd/update.sh` first: fetch,
  fast-forward, `npm ci`, build, and the clone's environment when it changed.
- **Before any secret:** the update runs before the sign-in to Infisical, so
  no build script sees one. Install scripts of dependencies never run
  (`--ignore-scripts`, as in the images).
- **A failure never stops the worker.** With no network, or after a failed
  build, the version that worked runs. The commit that failed is tried again
  after an hour, or replaced by the next merge.
- **Switch it off** with `~media-worker/.config/media-worker/no-self-update`.

## Alternatives

- **By hand, as before:** safe, but it stops the work at every worker change.
- **A sudo rule for the agent:** it would give the agent rights on the owner's
  Mac. Agents never use sudo.
- **The worker image in Docker:** no GPU on macOS, which the clone needs.

## Consequences

- **Merged code runs on the Mac without a manual step.** What limits it: `main`
  takes only pull requests with a green `ci-ok`; the `media-worker` user cannot
  read the owner's home; the worker has no storage or database credentials.
- A worker change is deployed before the Studio that needs it: merge, wait for
  the new commit in the log (`worker started`, `commit`), then update the
  Studio.
- The production worker (homelab) is not concerned: it runs a pinned image.
