# ADR-M28 — How the Autopilot gives a video its hour

- **Status:** Accepted (V14-5)
- **Requirements:** FR-AP-2 to FR-AP-7

## Decision

Every minute, and when the Studio starts, look seven local days ahead. A preview
uses the same rules with the proposed settings. It has its own reader of stored
AI reports, so no worker can see a request for a reading from the preview.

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
being made. Each has its own hour. Never move a film to another hour to fill a gap.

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

For an hour still ahead, remember what is in the way without adding a log
line each minute. In the same transaction that moves the channel's clock
forward, write one empty decision per lost free hour. For an unfinished video
keep its original filled decision and record the miss separately. The log
survives a restart. Telegram is best effort. Hold messages through quiet hours
and claim them before sending, so two passes cannot send twice. A crash after
the claim can lose a message.

## Alternatives and consequences

- Scheduling jobs for the week would leave old instructions in the queue
  after the owner changed a setting or pressed Stop.
- A reserve of films with no hour could take the next free hour on completion
  and push aside a choice the owner made.
- The previous version can ignore the extra columns in migration 0043.
  Channels still begin switched off.
