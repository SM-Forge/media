# ADR-M27 — One yes for a finished video, kept as what was shown

- **Status:** Accepted (V14-6)
- **Requirements:** FR-AP-5, FR-PO-4, FR-NT-3

## Context

A video took three answers at its end: the final, the publish pack, and the post. With the
Autopilot (#395) the owner gives one, on a page, in the Inbox or in Telegram, or none: in Full
auto a message says what goes out and when. Such an answer must be about exactly what the
owner saw, and "nobody objected" must never mean "nobody was told".

## Decision

**A video the Autopilot began is finished by itself; what goes out is decided apart.** Its
final and its pack always pass their gates, and it takes the hour it was made for. Whether
its posts may go out is `standingOf` (`domain/one-yes.ts`), one pure function that whoever
posts, shows or tells asks anew each time. It takes the place of the channel's
`channel_posting.before`. A video the owner began has no row in `autopilot_start`: none of
this reads or changes anything for it.

**A yes is a hash of what was shown,** by platform: film, cover, texts, account and hour. So
is the message with the Stop. Nothing has to notice a change: a hash that does not fit is no
yes, and it asks again. A yes that comes with another hash than the one of now changes
nothing (409). It is written under the locks of the calendar, with every platform and the
approvals of the final and the pack, in one transaction.

**It waits for a yes, in this order:** it changed since the yes; it was once told to wait; the
Autopilot of its channel is off; the channel asks always; it is one of the first; the message
did not arrive in time. Once the owner was told that a video waits, no setting takes that back.

**One of the first** is a video while fewer than `gentle` _other_ videos the Autopilot made for
the channel have the owner's yes, in any mode. One that was only made, or got a No, does not
count. One with a yes that was deleted since does.

**Telling.** The message comes `noticeHours` before the hour, and counts if Telegram took it at
most 30 minutes late. Where that time is between 22:00 and 07:00 on the channel's clock, it
comes the evening before, from 21:30 to 22:00: never at night, never with less time. A video
that is not finished by then cannot be told and waits for a yes. With 4 hours that is every
post before 11:00. No Telegram, or its messages switched off: it waits from the start. Other
messages about these videos wait for the morning too, except "it could not be stopped".

**Late** stays as it was (FR-PO-7): within the limit a yes sends it at once. After that, or when
the film was finished after its hour, the owner chooses the next free hour or "now". Nothing
takes another hour by itself.

**The Stop** (ADR-M25): while it holds, no yes is taken. A yes from before counts for an hour
still ahead; an hour that passed during it is asked about.

**No** stops every post and keeps the video. Its hour stays empty for the Autopilot
(`leftEmpty`); the owner can use it, or let the video go out after all.

**Change something.** Texts and cover change at their step while the video stays finished. For
the film the approved final goes back to its gate (`reopen`), the posts are taken away and the
hour is kept in `autopilot_start.hour`, which `freeHours` respects. Not while a platform has
the film: a No takes it back first.

## Alternatives

- **Hold the final and the pack at their gates until the yes:** then Full auto, a message that
  did not arrive and a changed text each need a way of their own.
- **A flag "approved" that a change clears:** each place that changes something must know.
- **No quiet hours for an early post:** the owner sleeps through the message and it goes out.
- **The yes takes the next free hour when it is late:** the owner said yes to another hour.

## Consequences

- A film with a fault that its one repair did not end still stops at the final (ADR-M26). The
  owner approves it there, and the yes comes after: two answers in that rare case.
- The calendar can stop, move or retry one post of such a video; the yes is only on its page.
  A moved post asks again.
- "It arrived" means that Telegram took it, not that it was read.
- A channel that posts in the morning in Full auto needs its film the evening before.
