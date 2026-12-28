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
stands for: its data names the row, the topic and the latest decision about the hour
when the message was shown, not an hour or a title. Once
the matter has changed or is over, the button does nothing and says so, as in
ADR-M21. A note the owner has seen is a muted row; only one that is there now can
be marked. An absence of the Studio is news for a day, and its "OK" is that of the
posting page. The morning summary is one for each time zone.

What makes a matter the same is in its key: the hour, the video, the sign-in that
ended (its `connected_at`), the absence. The AIs' limits have one key for all, and
`at` of the row says until when the used-up window lasts: before that time it is the
same matter, however often the readings go away in between, and after it a new one.
An old reading that said "used up" counts until its reset. An account that was good
again for a day and then is not is news. The page's "seen" follows the same rule
(`sameMatter`). A question about a topic is the exception: its message said that no
answer is needed, so when the hour is open again it is asked again.

"You see it before it goes out" is written down before the owner reads it: a line
`topic_asked` for that topic and hour, by the pass of every minute, and by the message
just before it is sent. Reading the page or its count writes nothing: the page says the
sentence only once the line is there (`promised`), at most a minute later. A yes given
before that writes the promise itself. So the video waits for the owner's yes whatever they answer, or do
not answer, and whatever changes afterwards. A yes keeps it with the choice, too
(`seeFirst`).

Only a message that arrived, or a note the owner marked as seen, holds back another
one. The clock is asked directly before each message, not once for a batch.

In the quiet hours nothing is sent; what still holds at 07:00 is told then. A
matter that is over by then is never told. If the Studio dies between sending
and noting the answer of Telegram, the message can come again, as in ADR-M27.

An hour has one identity: the number of its latest line in the log. The page and the
buttons bring it back with every answer, Undo brings that of its own answer, and one
place compares it. The title of the topic was no proof: the owner can choose the very
topic the Studio had suggested, and an hour can be emptied, opened and emptied again.

One question about a topic at a time for each channel, because the hours after
it depend on the answer. The last moment is three hours before the hour, the
allowance of ADR-M28 for making a video.

There is one Stop in the interface. It is that of ADR-M25, which stops posting
too. The old switch for posting alone is gone; a Studio where only the posting
was stopped says so, and "Go on" ends that; after a Stop for everything it is a
second "Go on".

## Consequences

- Messages about the steps of an Autopilot video come from here, not from the
  general ones of FR-NT-1, so that a video is not told twice.
- A message can come up to 5 minutes after its reason.
- "Go on" names the Stop, or the pause, that the owner saw, and "OK" the window of
  the AIs. The server refuses it when there is another since, and when it names none (a page
  from before the update): "Load the page again". With only the posting
  stopped (by an older Studio), both "Go on" and "Stop everything" are there.
- The Stop says what is true after it, not what was asked: the web reads the state
  again when an answer is lost, and Telegram names what a platform could not give back.
- A pause after failures ends with "Let it go on", which counts from zero. There
  is no single trial video: three more failures pause it again.
