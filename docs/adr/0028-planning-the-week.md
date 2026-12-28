# ADR-M28 — How the Autopilot gives a video its hour

- **Status:** Accepted (V14-5)
- **Requirements:** FR-AP-2 to FR-AP-7

## Decision

Every minute, and once the Studio answers, look at the hours that are near
enough to begin a video for. A pass never fails: a fault is logged once for as
long as it lasts, the other channels go on, and the next minute tries again.

A preview shows seven local days with the same plan over all channels, with the
draft of one of them in the place of its saved settings: what is left of a day
or of the AIs for one channel depends on the others. It has its own reader of
stored AI reports, so no worker can see a request for a reading from it, and it
writes nothing.

Give each channel one turn, starting with the one that has waited longest since
its last start. Break ties by channel id. Look at hours in order. A week begins
on Monday on the channel clock. Count both starts and the hours they are for
against their respective weeks. Deleting a film frees neither count. The day
over all channels stays the one in ADR-M25.

The usual night starts at 20:00 on the channel clock. The optional morning
starts at 07:00. Allow three hours for making, checks and one repair. Move the
start earlier if the message of ADR-M27 needs it. This is an allowance, never
a promise or a timeout. With less than three hours until posting, leave the
hour alone. Missing the message alone costs the automatic yes. A reserve of
two lets the Studio prepare the next two hours early, including films still
being made. Only an hour that can still get its video takes a place of the week,
a part of the reserve or a topic from those after it: not one with less than
three hours left, nor one whose week, day or AI stays full until then. Each has its own hour. Never move a film to another hour to fill a gap.

A choice by the owner is kept in the log. It has to be in the three offered
when chosen and still fit at the start. Asking about a sensitive topic never
takes the place of the yes to the finished video. Keep that requirement on
the start, even across a change of mode.

## Why check twice

While a limit is being read the owner can change anything. Inside
`startByItself`, hold the channel and its posting hours before the Stops and
the two Autopilot rows (ADR-M24). Read the plan again before making anything.
The next transaction sees the previous start, its hour and the reason together.
A worker can change AI during a film. Count starts since each AI's own reading
against that AI until it reports again. This may leave room unused.

## The reason of an empty hour

For an hour still ahead, remember what is in the way without adding a log
line each minute, and only once the plan over all channels has its last word.
The first reason of this list that is true counts: a Stop, a pause, no account,
the week is full, too late, no topic, no answer, the starts of the week, the
day, the AIs. The last look more than three hours before the hour decides.
If the Studio was away then, it is "too late".

Once an hour is over, write one decision for it (`settleHours`). Whoever changes
the hours, the time zone or the settings, switches the channel off or archives
it does this first, in the same transaction. So a missed hour is judged by the
rules it was missed under. An archived channel misses nothing.

An hour the owner filled by hand needs no decision: the post is its record. For
an unfinished video keep its original filled decision and record the miss
separately. The log survives a restart.

## Telling the owner

One message for a pass, about all channels: which, how many hours, and why. Each
hour stays in the log. A channel in its quiet hours waits for the morning. Send
first, then mark (as in ADR-M27): after a crash in between a message comes twice,
which is better than never. One pass at a time sends, so two do not both. A
message Telegram does not take is tried again the next minute.

## What a look costs

Read the facts of all channels together, so the number of queries grows neither
with the channels nor with the years. Starts count for two weeks back. Only the
rule "never the same video twice" looks at every title of the channel, and
topics are read only while an hour near enough waits for one.

## Alternatives and consequences

- Scheduling jobs for the week would leave old instructions in the queue
  after the owner changed a setting or pressed Stop.
- A reserve of films with no hour could take the next free hour on completion
  and push aside a choice the owner made.
- The previous version can ignore the extra columns in migration 0043.
  Channels still begin switched off.
