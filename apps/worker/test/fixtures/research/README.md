# Research fixtures (V1-14)

Briefs as an agent returns them in `structured_output`. The tests wrap each
one in the `claude -p --output-format json` envelope that
`packages/agents/test/fixtures/claude/success.json` recorded, and replay it
through the real `ClaudeCliRunner`, so CI never calls a CLI (TS-4).

They were written for the tests, not captured from a live run, so CI stays
offline; the live web run of V1-26a is recorded in its PR.

- `text-brief.json`: a text topic; every number in the angle is in a fact.
- `app-brief.json`: an app promo; repo facts cite `repo:<path>`.
- `app-web-brief.json`: an app promo from a repository URL; facts cite the
  pages read on the web.
- `unsourced-number.json`: the angle states a number no fact backs.
- `missing-source.json`: a fact with no source.

## Script fixtures (`../script/`, V1-15)

Scripts written for the brief of `text-brief.json`, in the same recorded
format: `en-script.json` and `fr-script.json` meet every rule;
`missing-sections.json` lacks sections its story needs and
`mixed-language.json` has a French section in an English script.

## Storyboard fixtures (`../storyboard/`, V1-16)

Plans for `../script/en-script.json` (ADR-M10), on the channel id
`6f1c1b7e-0000-4000-8000-0000000000c1`: `plan.json` meets every rule and
files one scene request; `unknown-scene.json` uses a scene that is not in
the library, `out-of-bounds.json` a scene shorter than its minimum, and
`missing-section.json` leaves a script section without a scene.
