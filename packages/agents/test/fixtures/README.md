# Recorded CLI outputs (TS-4)

The AgentRunner tests replay these files instead of calling a CLI, so CI never
calls `claude` or `codex`.

- `*/success.json`, `*/web.json`, `*/bad-model.json`: **recorded** with
  `scripts/record-fixtures.mjs` (claude CLI and codex CLI, 2026-12-24), then
  sanitised: ids and paths are replaced, and of each event only the fields an
  adapter may read are kept.
- `*/usage-limit-*.json`: **reconstructed**. Hitting a real limit on purpose
  would burn the subscription, so these follow the messages the CLIs print
  when a limit is reached. Replace them with a real capture when one occurs
  (the worker logs failed runs that match no pattern).
- `claude/usage-limit-stream.json` is reconstructed. The installed CLI binary
  identifies the `rate_limit_event` and `rate_limit_info` envelope and describes
  the top-level status as the currently limiting window. It documents
  `resetsAt` in epoch seconds. The stream order and values are synthetic.
