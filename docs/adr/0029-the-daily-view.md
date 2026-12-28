# ADR-M29 — The Autopilot's daily view, and one message for each matter

- **Status:** Accepted (V14-9)
- **Requirements:** FR-AP-3, FR-AP-8, FR-NT-1, FR-UI-12

## Decision

What the page shows is worked out when it is read: from the plan of ADR-M28, the
yes of ADR-M27 and the last stored readings of the AIs. Nothing is written, and
no AI is asked. The messages are worked out from the same, so the page and
Telegram cannot say different things.

A matter is a kind and what it is about: an hour of a channel, a video, a week.
Each has one row in `post_message`, written before the message is sent. That row
is why nothing is told twice, also after a restart, and it is what a button
stands for: its data names the row and the topic, not an hour or a title. Once
the matter has changed or is over, the button does nothing and says so, as in
ADR-M21. A note the owner has seen is a muted row.

In the quiet hours nothing is sent; what still holds at 07:00 is told then. A
matter that is over by then is never told. If the Studio dies between sending
and noting the answer of Telegram, the message can come again, as in ADR-M27.

One question about a topic at a time for each channel, because the hours after
it depend on the answer. The last moment is three hours before the hour, the
allowance of ADR-M28 for making a video.

There is one Stop in the interface. It is that of ADR-M25, which stops posting
too. The old switch for posting alone is gone; a Studio where only the posting
was stopped says so, and "Go on" ends that too.

## Consequences

- Messages about the steps of an Autopilot video come from here, not from the
  general ones of FR-NT-1, so that a video is not told twice.
- A message can come up to 5 minutes after its reason.
- A pause after failures ends with "Let it go on", which counts from zero. There
  is no single trial video: three more failures pause it again.
