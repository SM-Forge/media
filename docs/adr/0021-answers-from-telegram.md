# ADR-M21 — Answers from Telegram are asked for, and checked against what was shown

- **Status:** Accepted (V13-6)
- **Requirements:** FR-NT-3, FR-PO-4 to FR-PO-7, NFR-5

## Context

A press on a phone acts on a public post. It can be old, pressed twice, or arrive after
the Mac slept. The Studio is on a private network and has only sent to Telegram so far.

## Decision

- **The Studio asks.** `getUpdates` with a long wait, for presses only. No webhook, so no
  open port. Telegram allows one reader per bot: the Studio needs a bot of its own.
  When another program reads the same bot (409), the Studio says so in its log, takes
  nothing away from it, and goes on posting.
- **One person counts:** `TELEGRAM_CHAT_ID` in a chat of two; in a group,
  `TELEGRAM_USER_ID`. Without it a group gets no messages about posts. Everybody else is
  ignored without an answer.
- **A button holds the id of a `post_message` row and the answer,** nothing else. The row
  knows the post, the hour, and a hash of film, cover and text. The calendar checks all
  of it under its own locks, then does what a click in the Studio does. So a press works
  once by itself: after the first, the post is not in that state any more.
- **A message is open as long as what it says holds.** Its text and buttons come from the
  posts as they are now, whoever decided. An edit that failed is made up for a minute later.
- **Stop wins.** Over a Yes that arrived with it, and after a Yes as long as the message is
  open. The answer is read from the post after the Stop: stopped, online, or not given back.
- **What waited comes first.** After a gap, posting waits for the answers, 8 seconds at
  most. A Yes past the limit is refused by the calendar. "Post it anyway" has no hour of
  its own: if it may have waited longer than the channel's limit, it is asked for again.
- **Yes is asked for a day before the hour,** when the plan has settled.

## Alternatives

- **A webhook.** Needs a public address. **Signed buttons:** the 64 bytes are few, and the
  row is needed anyway to change the message.
- **Remembering which press was handled.** The state of the post says it, over restarts too.

## Consequences

- Telegram keeps a press for 24 hours. After a longer sleep it is lost, and the message
  still has its buttons.
- A Studio cut between sending and writing that down sends the message again; both work.
- Telegram takes no button to `localhost`: the link is then a line of the text.
- It is wired only where the Studio posts, so nothing changes before the real platforms.
