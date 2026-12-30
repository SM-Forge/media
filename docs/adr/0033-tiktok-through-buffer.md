# ADR-M33 — TikTok through Buffer

- **Status:** Accepted by the owner on 2026-12-30 (#465). V16-1 enabled the simulator, V16-2 the connection, V16-4 the numbers.
- **Requirements:** FR-PO-1, FR-PO-3, FR-PO-5, FR-PO-6, FR-PO-8, FR-ST-1, TC-6

## Decision

TikTok keeps posts from an unaudited app private. Its
[sharing guidelines](https://developers.tiktok.com/doc/content-sharing-guidelines)
exclude tools built just to post to one's own accounts. For TikTok alone the
owner made an exception to “official APIs only”. The provider will be
[Buffer](https://developers.buffer.com/) on its free plan.

Buffer sees the film, the caption and the account's post statistics. The owner
chooses one TikTok account for each channel. As with the other platforms, the
channel's list still decides where to post. Connecting an account leaves
existing hand posts with the owner, including their text and reminder.

- Keep the film here until its hour so Stop still works. In the first half of
  [ADR-M20](0020-platforms-behind-one-interface.md), Buffer fetches the film
  by link and stores it. Create a hidden draft with `createPost` and
  `saveToDraft`. Store the draft reference before the second half calls
  `publishPostNow` on that same draft. After a lost answer, look it up.
  Ask the owner if uncertain. Never send another copy on a guess.
- The free plan has no custom cover. TikTok uses a frame of the film.
  Allow ten minutes and 2,200 characters. Keep 15 posts per account in
  24 hours, the lower of TikTok's typical 15 and Buffer's reported 30.
- Buffer refreshes numbers for 30 days. Read daily through day 30 and keep the
  last count. The last comparison is at 28 days. Saves, followers and the
  retention curve are unavailable and stay null.

## Connection (V16-2, FR-PO-1, FR-PO-2)

[Post metrics](https://developers.buffer.com/guides/post-metrics.html) require
`insightsRead`, unavailable to OAuth App Clients. Revisit OAuth if that changes.
The owner pastes a personal API key over HTTPS. The Studio asks for three days of totals even without posts. It also asks
for one post with metrics and reads a referenced asset when possible. Channel scopes describe
the social account. They cannot prove the key has write permissions. There is
no test upload or post.

A ready sign-in lives in memory up to 15 minutes. The chosen Buffer channel ID
is the external ID. Vault seals the key and organization ID together in each
account row. Reuse takes only a row ID. Replacement locks TikTok rows in ID
order and reseals each reachable account sharing the old key with its own row
binding. A revoked key needs replacement. A disconnected, locked or missing
account needs attention in Buffer. There is no migration.

## Posting (V16-3, FR-PO-5, FR-PO-6, FR-PO-9)

The film first, then a hidden draft, then that same draft goes out. What the Studio
stores moves with it: `film:<account>:<asset>`, `draft:<account>:<asset>`
right before a draft is tried, then `post:<id>`.

| Step               | What it does at Buffer                                                                                        | If its answer gets lost                                                    |
| ------------------ | ------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `start`            | Buffer fetches the film from the link                                                                         | A film without a post, which Buffer deletes after 7 days. It is sent again |
| `look` at the film | Once it is stored, creates the draft                                                                          | The next look finds the draft by its mark                                  |
| `publish`          | Reads the post and the limit of the day, gives it the text, the AI label and the cover, then `publishPostNow` | A look at the post. A post that is sending or sent is never sent again     |
| `look` at the post | Reads its state                                                                                               | It is read again                                                           |

- **Can a draft take a film that is still processing? No.** `createPost` refuses it.
  So the look waits until the film is ready, and creates the draft then. The draft has
  a mark for a text: a look does not know the real one, and it can still change.
- **How long must the link live? Until Buffer has stored the film.** The post holds an
  asset of Buffer's, not our link. Our 15 minutes are enough: Buffer fetches at
  once. A link that ends too early is a refused film, which is sent once more.
- **Only a stored id is ever published.** The text of the draft carries a mark with the id of its film, which
  goes to Buffer once for each try; `publish` replaces it. A draft whose answer got lost is found by this mark,
  its film and its account among the last 20 posts. The owner's own post with the same film has no mark: it is
  never changed or deleted, but once it is out, the film counts as out. Should that list be behind, a second hidden
  draft is made. The first can never appear: nothing publishes a draft whose id is not stored. The same holds
  for one that a run makes after another run took over; the story of the post names that one.
- **Asked again right before `publishPostNow`:** the Stop, the pause, the hour, the yes, the list, the texts, the label,
  the account and the claim itself. A Stop that comes after that request began is too late, and the owner is told.
- **What is let go of is deleted** (`discard`): after a Stop, a pause, a move or a changed text. A restart in
  the middle deletes it then. Its state is read first, and only a draft is deleted. If Buffer does not confirm it, or a draft was tried and the list does not show it,
  the story of the post says so; that draft cannot go out by itself. A post that failed at TikTok stays in Buffer
  with its reason. A draft also stays when the whole channel or video is deleted in the short time that it exists, and is as hidden.
- **What the owner did with it in Buffer is theirs.** A draft that has an hour there, waits for an approval or is out
  is not published and not deleted. The Studio looks at it, and asks when it cannot tell.
- **At most two tries.** Buffer says yes to `publishPostNow` and still shows a draft: once more after two minutes, for the
  same draft, and then the owner is asked. When they say that it is not there, that same post is sent, also a failed one.
- **`UnauthorizedError` on a post is not a bad key.** Buffer says it of a post that is sending or
  sent, so the post is read again. A missing permission is a new sign-in: another key.
- **An error of Buffer has a sentence and no code.** A refused post is sent once more as a new one, so only words
  that clearly say that TikTok did not take it count as refused. With all others it may be online: the owner is
  asked, and nothing is sent.
- **The limit of the day** is asked with the post, before anything is changed, since
  `publishPostNow` has no answer for it. It is tried again on the next day of the account's
  own clock; by then the channel's limit for a late post has passed, and the owner is asked.
- **The cover is the frame at 2.25 s.** The words of an opening scene come one after
  another. The slowest entrance of four lines is over after 2.22 s, and a spoken hook
  of 5 to 8 words is still on screen: a scene stays 0.6 s after its last word landed.
  This is reckoned from the scenes, not measured on films.
- **A normal post costs 8 of the 1,000 requests** in 30 days, when Buffer stores the film while it holds the upload
  and TikTok takes a minute: the film, the draft, three to publish, and three looks. A slow one, with a minute and a half for the film and
  three minutes at TikTok, costs 11. An upload does not count. Each wait for the next look is twice as long
  as all before it, from 20 seconds to 15 minutes, and 6 hours after the first six.

## Numbers (V16-4, FR-ST-1)

The free plan gives 1,000 requests in 30 days for a channel, and posting needs them too. So
one request lists all sent posts of an account, once a day, also for several channels.

- **The time is `metricsUpdatedAt`.** Unchanged, nothing is stored, not even a day.
- **0 is not a count where TikTok gave nothing.** Without views nothing is given yet. No time
  watched next to views is null. Reach is never used.
- **The first reading after 30 days is the last.** It sets `final`, also when the count is the
  same, or when Buffer has stopped listing the post: the free plan shows 30 days.
  A post without any numbers by then says that they are not told.
- **A post by hand is found by the video ID in its link.** A short link has none, and following
  it would be a request to TikTok: the owner is asked for the full link. A new or corrected
  link waits for the reading of the day.
- **The list is read newest first,** until all posts are found, to 30 days before the oldest of
  them, and at most 5 pages. What was not reached is "unknown", never "gone".
- **Under 200 requests left, the numbers wait** until the window resets. No answer is tried
  again after 4 hours, because an odd answer can count as a request too.
- **A key without the permission for numbers** asks the owner for another key. The account
  stays connected and still posts.

## Changing provider

Stop posting, settle drafts with the old provider and reconcile uncertain sends.
Replace the TikTok `PlatformPart` and sign-in behind the same contract. Check
capabilities and run the shared tests against a local server. Reconnect accounts
and map existing references using verified public links before enabling reads.
Keep historical numbers. Never treat a Buffer reference as another provider's
identifier or republish an old post.

## Going back one release

There is no migration. The previous calendar accepts TikTok in `Platform`,
including hand posts and posts with a `postedAt`. Its sender skips TikTok.
Its `PostingPlatform` rejects TikTok in account and statistics responses.
The old posting overview also rejects TikTok in its list of silent platforms.
The old channel statistics query still returns all accounts, even though its
post query hides TikTok and its numbers. A stored account thus breaks both
Accounts and channel statistics in the old browser.

1. Stop posting and Autopilot. Back up the database. On the newer version,
   check each outstanding TikTok post and settle any uncertain send. Do not
   go back with a send or draft unresolved.
2. In Accounts disconnect TikTok on every channel, keeping pending posts by
   hand. Check that no TikTok account remains, no TikTok post is waiting to
   send and no platform warning for it remains. Leave posted rows and their
   readings in place. If the newer version cannot do this, stay stopped and
   recover it first. The story page of a post with the line “Buffer did not confirm
   that its hidden draft is deleted” does not open in the previous version.
3. [Go back](../DEPLOY.md#go-back) and reload the browser. Check Accounts,
   calendar, the hand reminder, channel and video statistics. TikTok readings
   are hidden until the newer version returns. Check posts against what is
   online before the owner resumes posting.

To rehearse locally, use a simulated channel, a hand post, a pending post
and a published one with readings. Follow the steps above against the same
database. After upgrading again verify the readings and reconnect the account.
Confirm the hand posts still belong to the owner.
