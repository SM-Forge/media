# ADR-M25 — One Stop for everything, and one way for the Autopilot to start

- **Status:** Accepted (V14-2)
- **Requirements:** FR-AP-2, FR-AP-3, FR-PO-5

## Context

The Autopilot (#395) will begin videos and searches by itself. Its brakes come first: one
Stop for searching, making and posting; a pause after 3 failures in a row; a daily maximum.
There was already a Stop for all posting and a pause of posting for a channel, whose
guarantees are tested minute by minute.

## Decision

**One way to start.** `startByItself` (`autopilot/start.ts`) is the only way anything begins
for the Autopilot. In one transaction with the start it checks the Stop, the channel's
switch, the pause and, for a video, the daily maximum and the AI limits (a check that must be
passed in), and writes the start down. Whoever begins something for the Autopilot takes a
`MayStart`, which only this function can make, and not a transaction:
`VideoService.makeByItself` does. **Nothing else may start for the Autopilot.** A test reads
the code in `autopilot/` for ways around it.

**The Stop is a time, and holds what began before it.** `settings.stopped_at` for everything,
`channel_posting.stopped_at` for one channel.

- _Making and searching:_ a job of a video or search that began before the Stop is never
  handed to the worker (`jobs/lanes.ts`). That is one place for every stage: a next step, a
  new try, a drawing, the end of an AI limit. What a worker has at that moment ends, its
  result is kept, and the next job waits. Set hours and the daily search do not start.
- _Posting:_ a Stop also sets `posting_stopped` (or `paused` of the channel). Posting itself
  is unchanged, so the guarantees of FR-PO-5 are too.
- _By hand:_ videos the owner had started before are held as well, as the approved prototype
  says ("What is being made stops"). What the owner starts after the Stop is made to its end
  (`video.by_hand_at`, or its creation): a new video, "Start now", a new try, a step made
  again. It is not posted. A yes at a gate is kept, but is no start. Only the routes of the
  owner call `byHand`. Pressed again, the Stop holds those too.

**The two states cannot contradict each other.** The database refuses a Stop with posting on
(two checks). Under a Stop, posting alone cannot be switched on (409). If posting was stopped
on its own, before or during the Stop, that is kept (`posting_stopped_alone`, `paused_alone`)
and stays afterwards. Both Stops, for all and for the channel, have to end.

**Going on fires nothing at once.** Held jobs come back in the queue's order, one per lane.
Set hours that passed start then, and wait in that same queue. A post whose hour passed before
the end of the Stop (`went_on_at`) is asked about, also within the channel's late hours. The
Stop of posting alone keeps its old rule. A search that was left out is not made up for.

**Failed** has one definition, `countsAsFailed` (`domain/autopilot.ts`): a step of a video the
Autopilot began ended as failed after its own new tries. Not: an AI limit, the owner's cancel
or No, a job no worker reported on (sleep), no internet. The last one is read from the
error's text, so an unknown wording counts as a failure: it pauses too early, never too late.
A video counts once. A finished one sets the count back; so does the owner, by ending the
pause or by switching the channel off and on. The pause stops new starts only: what is being
made and what is planned goes on. The end of a Stop does not end it.

**The daily maximum** counts the videos the Autopilot started (`autopilot_start`), over all
channels, also when the video or channel is deleted since. Videos started by hand never count
and are never blocked. The owner's day is the calendar day in the time zone in which most
channels with posting hours post; if two are even, that of the oldest channel; UTC without
any. So it needs no new setting, and a day of 23 or 25 hours is one day.

**Locks.** The order of ADR-M24 holds. Whoever begins something shares the row of `settings`
(`readStops`) and only then reads the channel's Stop; both Stops change that row, so each
is before the start or after it. Of two starts the second waits for the row of `autopilot`.

## Alternatives

- **A flag on every held video:** the Stop would lock them all, and miss one being created.
- **Cancel the jobs and start them again later:** loses tries and finished drawings.
- **Hold in `advance`:** misses new tries, drawings and the end of a limit.
- **One column for both states:** the page could no longer stop only posting.
- **A time zone setting:** one more thing to set; it can still come if the rule is wrong.

## Consequences

- A step that is held looks as if it waits for the worker. The page can say more with
  `stop.at`, the channel's `stoppedAt` and `stop.held`.
- If the owner changes the time zone of their channels, the day changes with it at once.
- What is not the Autopilot's stays outside the Stop: voice tests and STYLE.md runs.
- A repair the Studio starts by itself (#402) must not call `byHand`.
- The version before works on the new database: columns with defaults, and a table. It does
  not know the Stop for making, but the one for posting holds there too.
