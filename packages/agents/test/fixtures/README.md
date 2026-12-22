# Recorded CLI outputs (TS-4)

The AgentRunner tests replay these files instead of calling a CLI, so CI never
calls `claude` or `codex`.

- `*/success.json`, `*/bad-model.json`: **recorded** with
  `scripts/record-fixtures.mjs` (claude CLI and codex CLI, 2026-12-22), then
  sanitised: ids, paths and the login's expiry are replaced.
- `*/usage-limit-*.json`: **reconstructed**. Hitting a real limit on purpose
  would burn the subscription, so these follow the messages the CLIs print
  when a limit is reached. Replace them with a real capture when one occurs
  (the worker logs failed runs that match no pattern).
