# Topics: discovery, the library, rollout and rollback (V15)

PRD FR-TP-2, FR-AP-*. Verified offline for #448; see "What the tests prove".

## Settings of a channel

Topics page → Discovery settings. Until a channel saves its own, it has the
defaults and searches on the Studio's schedule (`TREND_SCAN_CRON`, UTC, 05:30).

| Setting                                           | Default      |
| ------------------------------------------------- | ------------ |
| Follow the Studio's schedule                      | on           |
| Search every day, at a time on the posting zone   | the Studio's |
| Topics per search (1 to 10)                       | 10           |
| Days a topic can be chosen automatically          | 7            |
| Days unused and dismissed topics are kept         | 30           |
| Wait for the day's search before choosing a topic | off          |
| Without a fresh topic, take an older eligible one | on           |
| Keep a confirmed topic as it is                   | on           |

One search per channel and local day; one started by hand counts. A Stop holds
the daily search, not one by hand. A time the clocks skip comes after the
change; one that comes twice is searched once.

## The library

Each topic is in one tab: **New** (of the latest successful search),
**Previous**, **Selected** (a coming posting hour holds it), **Used**,
**Dismissed**. It can be searched, filtered, sorted and grouped, per channel or
over all, and each topic has a page with its evidence, score and history.

- A selection is `provisional` (a later search may replace it),
  `awaiting_approval`, `confirmed` or `locked`.
- The owner can schedule, confirm, lock, unlock, replace, move, remove from the
  plan and start now. A removed topic is not planned again until they choose it.
- Age counts from the day a topic was found. Past its eligible days it is not
  chosen automatically; past its kept days it is **hidden, not deleted**, and a
  larger number shows it again. Used ones, and ones the owner chose or was
  asked about, stay.

## Migrations 0045 to 0047

| Migration | Change                                                                                                       |
| --------- | ------------------------------------------------------------------------------------------------------------ |
| 0045      | New table `channel_discovery`                                                                                |
| 0046      | New table `topic_history`, columns `trend_topic.summary` and `scoring`; copies what is already known into it |
| 0047      | New column `channel_discovery.studio_schedule`; rewrites the rows that held the marker `studio` as a time    |

No table or column is removed. What the backfill cannot know stays empty: old
topics have no summary or four criteria, and a dismissal without a record is
only a status.

## Rollout

Steps and safety nets: [DEPLOY.md](DEPLOY.md). A merge deploys nothing; the
owner's yes is needed. Studio and worker are deployed together.

1. `deploy/media.sh status`: note the commit that runs. It decides what "go
   back" means below.
2. Tell the owner what changes by itself: topics older than 30 days are hidden
   and ones older than 7 days are no longer chosen automatically; a confirmed
   topic is kept as it is.
3. `deploy/media.sh deploy <commit>` of a commit whose CI run on `main` is
   green. It makes a backup, then migrates.
4. `deploy/media.sh status` and `logs migrate`, `logs studio`. Then the owner
   looks at the Topics page and each channel's next search.

## Rollback

Prefer fixing forward. `deploy/media.sh back` keeps the migrated database (it
warns and asks); an older build then runs on newer data:

| Build that would run again           | What goes wrong                                                                                                                                                                                          |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Before V15                           | Channel preferences, windows and history are ignored. What happens meanwhile is missing from the history for good: the backfill runs only once                                                           |
| `86a3d17` to `c4e869f` (before #455) | The flag of 0047 is unknown: a channel on the Studio's schedule runs at its stored time or not at all. Saving "follow" there loses its own time; after going forward, check each channel's schedule once |
| Before #458 (`7175749`)              | New lines of the Autopilot's log are unreadable, a locked topic counts as confirmed, releases are ignored: a released topic may be planned again                                                         |
| Before #461 (`b56a7cb`)              | The reason `removed` is unreadable, and a removed topic may be planned again                                                                                                                             |

A search queued with fewer than 10 topics fails on a worker from before #453;
the next one is fine.

If the database must match the older build, `deploy/media.sh restore <backup>`
with the backup made before the deployment (the owner's yes first). It brings
back that database and its version, makes a backup of now, and stops posting.
**Everything made since is lost to the Studio**, and what went out since is not
known to it: check the platforms before "Go on". Do not undo the migrations by
hand.

## What the tests prove

All offline: recorded source answers, replayed CLI runs, simulated platforms
and Telegram, throwaway Postgres and MinIO.

| #448 asks for      | Where                                                                                                  |
| ------------------ | ------------------------------------------------------------------------------------------------------ |
| Discovery to posts | `test/e2e/discovery-publication.test.ts`                                                               |
| Repeated scans     | the same; `discovery-schedule`, `trends`                                                               |
| Failures           | `trends` (retry, usage limit, expiry), `autopilot-selections` (failed or missing search)               |
| DST                | `domain-discovery`                                                                                     |
| Restarts           | `discovery-schedule`; the end-to-end test (no second post)                                             |
| Expired selections | `autopilot-selections`, `topic-eligibility`                                                            |
| Concurrent actions | `autopilot-controls`, `autopilot-week`, `discovery-schedule`                                           |
| Legacy data        | `discovery-migration`, `topic-history` (backfill), `web/topic-page`                                    |
| AI limits          | `autopilot-controls`, `trends`                                                                         |
| Multiple channels  | `discovery-schedule`, `topic-library`, `autopilot-controls` (daily maximum over all)                   |
| Mobile             | `web/phone-lists`, `web/topic-plan` (phone layout, jsdom); `phone/pages` (widths, in CI's Chrome only) |
| Large histories    | `topic-library` (pages, index, capped timeline)                                                        |

Studio test names are files in `apps/studio/test`.

## Not proven

- No live source, AI or platform, and nothing on production.
- In the end-to-end test the steps between research and the finished film are
  written by the test; their own tests cover them.
- No older build was started against a migrated database: the rollback table is
  from the code and the migration tests.
- No person has looked at the new pages on a phone.
- The backfill of 0046 was not timed on a large database.
