# Research fixtures (V1-14)

Briefs as an agent returns them in `structured_output`. The tests wrap each
one in the `claude -p --output-format json` envelope that
`packages/agents/test/fixtures/claude/success.json` recorded, and replay it
through the real `ClaudeCliRunner`, so CI never calls a CLI (TS-4).

They were written for the tests, not captured from a live run: research has
no web access until V1-26, and Phase 0 already measured the CLIs (T5).

- `text-brief.json`: a text topic; every number in the angle is in a fact.
- `app-brief.json`: an app promo; repo facts cite `repo:<path>`.
- `unsourced-number.json`: the angle states a number no fact backs.
- `missing-source.json`: a fact with no source.
