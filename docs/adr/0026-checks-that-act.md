# ADR-M26 — Checks that act: a broken film is blocked, a fault repaired once, a doubt asked

- **Status:** Accepted (V14-7)
- **Requirements:** FR-AP-3, FR-RD-4, FR-RS-1, FR-PO-11

## Context

The checks of a finished film only told the owner what they found. With the Autopilot (#395)
nobody may look before a film goes out. So a check must be able to stop a film, to have it
repaired, or to ask. A false alarm costs a video, so few of them matter as much as finding
the faults.

## Decision

**Three classes, and each check is in one of them.**

- _Broken:_ never posted, in no mode, and no yes gets past it. Also for videos started and
  planned by hand. Only what can be measured with limits far from every good film
  (`checks/broken.ts`, no AI): unreadable, black, silent, cut off, wrong length, a scene
  missing. Dark is not black: a scene of a dark look that waits for its words shows its
  ground, its light and its grain, and a picture that is not there is one flat colour. A scene
  that opens on a word (`bare`) is only looked at from that word on. A black scene shorter
  than the 1 s of the black rule is a missing one.
- _A fault:_ a finding that names the step that caused it (`FilmFinding.redo`): a word not
  heard (voice), a text cut off or under the captions (storyboard), an effect as loud as the
  voice (preview), a picture with nothing drawn on it or a hole in it (final). One that is
  almost empty is a remark: it can be meant.
- _A remark:_ everything else. On the owner's films the texts "hard to tell from what is
  behind it" could all be read, so that check stops nothing.

**A broken film is stopped in two places.** At its gate: it opens in every mode, and approving
answers 409. And where posting takes the film: `Sending.claim` ends the post before any call,
whatever led there; what a platform already has with an hour is taken back. The way out is to
make the final again, which draws all of it, and if it comes out the same, the storyboard:
the page names both.

**A film from before was not measured** (`broken` is absent) and stays postable. A final is
only given to a worker that measures (`WorkerInfo.measures`), so no new film goes unmeasured;
the worker updates itself (ADR-M13). One that an older worker had in work during the update
comes back without a result: in a video of the Autopilot the owner is asked, by hand it goes on.

**One repair in the life of a video,** only if the Autopilot began it. `judge` marks it as due
in the transaction that saves the final. `Repairs` starts it through `startByItself` (ADR-M25)
with the kind of work `repair`: it is held by the Stop, the pause and the AI limits, is no
video of the day, and is counted in the same transaction. The database refuses a second one.
Only the steps that caused a fault are made again; what follows is made again as after a
revision of the owner (ADR-M16). The agent reads the finding as a comment with its moment. The
film with the fault goes stale at once, so nobody approves it meanwhile. With faults of two
steps, one after the other, the later one gets its own finding when it is its turn (`owedTo`),
in the same repair, and is made anew. The mode is read again when the repair starts: an owner
who wants to be asked by then is asked.

**After it the mode decides** (`check`): ask, or leave out. That holds for the same fault, a
new one and a broken film. If the Autopilot was switched off meanwhile, or the step cannot be
made again, the owner is asked. A video left out stays at its gate, without a message;
if the owner then has a step of it made again and there is still a fault, they are asked.

**Sources.** The research of an Autopilot video also answers what its sources say about the one
point the video turns on. No new AI run. `contradict`, `unclear` and no answer stop at the
research, in every mode, before anything is written. `agree` counts only with two different
pages that are sources of the brief's facts, else it is `unclear`. The text comes from web pages: it is
shown, and nothing acts on it but the verdict. In a video of the Autopilot an
English script must also have a source for the numbers it writes in letters, from thirteen on
(`ScriptInput.letters`). What can be read in two ways ("fifty-fifty", "the nineteen eighties")
passes. There a figure needs a source by its value too: 1.5 is no source for 15. By hand the owner reads the script, and only figures are checked, as before.

## Alternatives

- **An AI that watches the film:** costs a limit for each film, and cannot be measured.
- **All findings are faults:** on the owner's films most were false alarms.
- **A block only at the approval:** what is approved some other way would go out.
- **Fail the job of a broken film:** the queue would draw it three times, and the owner would
  see an error and not the film.
- **A new check of the sources by a second agent:** another run, and the same pages.

## Consequences

- An owner of an older worker waits for its update before the next final.
- An agent can be wrong about its sources. It is asked to say "unclear" then, and to never
  smooth a contradiction over.
- A film with a fault after its one repair counts as a failed video for the pause (ADR-M25,
  `countsAsFailed`), left out or asked about, once per video: a channel must not burn videos
  unnoticed. If the owner approves it after all, it ends the row as any finished video does.
  Not counted: a fault that was not repaired, as in "Ask me", a doubt about the sources, a
  sensitive topic, the owner's No.
- A repair that waits for the AI limits needs as much room as a whole video.
