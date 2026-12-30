# ADR-M22 — The numbers of posts: the latest whole, one row a day for a year

- **Status:** Accepted (V13-7)
- **Requirements:** FR-ST-1, FR-ST-2, FR-PO-6, NFR-5

## Context

The pages (#372) need the numbers of a post as they are now, views day by day, and
followers day by day. What was not stored cannot be asked for later. Each platform gives
other numbers, some of them late, and limits the calls that posting needs too.

## Decision

- **Two tables.** `post_numbers` holds the latest answer with the curve of who still
  watches; `post_numbers_day` the last answer of each UTC day without it. Followers have
  one row a day in `account_followers`.
- **Read less with age:** every 3 hours for 2 days, daily for 4 weeks, weekly to 13
  weeks, monthly to a year, then never. One video on three platforms makes about 140 rows.
- **Null is "not given".** `final` false next to it means "not yet". A number that was
  given before and is not now stays, and `older` says from when it is.
- **Nothing is added up or converted.** The row's platform is the source of a number.
  Instagram tells who still watches after 3 seconds, Facebook and YouTube the curve; none is
  worked out from the other.
- **Posting comes first.** No numbers are asked for around a post on the same platform, and
  after a limit the whole platform waits, as some count the calls per app.
- **A reading changes nothing about posting** but one thing: an access that is not good any
  more is `sign_in`. An account that may not read its numbers can still post.
- **`next_at` is the lock.** Whoever asks moves it on first and stores only if it is still
  there. So two runs store once, and a cut run is made up for after 5 minutes.
- **`source` names the post.** With another link it is another post, and its numbers start
  anew. `external_id` keeps another account from being asked for a post that is not its own.

- **A comparison is at the same age** (V13-8): a total of an old video says nothing about a
  new one. The page names the age. Several platforms are put together as the middle of their
  "times the usual", never as views.

- **TikTok is the exception** (V16-4, [ADR-M33](0033-tiktok-through-buffer.md)): read by
  account, once a day for 30 days, with the time Buffer gives. The lease is the same, on all
  posts of the account at once.

## Alternatives

- **Every answer as a row:** four times the rows for hours no page shows.
- **Jobs with a time in the queue:** one more place that must follow each deletion, and a
  burst after a sleep.
- **Followers from the daily account check:** its time drifts, so days would be missing.

## Consequences

- Days without a reading are normal: views per day are worked out between two readings, by
  their `at`.
- Correcting the link of a post by hand loses its daily numbers from before.
- A post that is `gone` is still asked for at its times until its year is over, once a day
  at most: a platform can be wrong, and the owner can bring a post back.
- The version before works on the new database: new tables, and two columns without a value.
