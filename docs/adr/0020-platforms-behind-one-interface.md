# ADR-M20 — Every platform behind one interface

- **Status:** Accepted (V13-1), sending added with V13-5
- **Requirements:** FR-PO-1, FR-PO-2, FR-PO-5, FR-PO-6, FR-PO-8, TC-4, TC-6, NFR-5

## Context

The Studio will post to Instagram, a Facebook Page and YouTube. Their APIs differ,
an answer can get lost at any point, and the real accounts come last. The Studio
may not pass films through itself (TC-6), and its daily backup leaves the machine.

## Decision

- **One interface, one set of tests.** `PlatformPart` is all that the rest of the
  Studio knows. The simulated platforms pass `platform-contract.ts`, and so do the
  real ones ([ADR-M23](0023-real-platforms.md)).
- **Sending has two halves.** `start` shows nothing to the public and gives what
  finds the post again; the Studio stores that. Only then `publish` puts it online.
  So a lost answer is followed by `look`, never by sending again. When `look`
  cannot tell, the owner is asked.
- **Early only where a Stop works.** YouTube gets its video before the hour, as it
  can be moved and taken back there. Facebook documents neither for a planned
  video, so it is sent at its hour, like Instagram. `can.early` therefore stands for
  all three: hand over early, move, take back.
- **Films.** Instagram and Facebook fetch the film from a presigned link. YouTube
  wants the bytes: `start` returns an upload address, and the worker sends the
  film there. The worker gets that address and no token. The address is a
  secret too, and is stored sealed.
- **Uploads are no jobs of the queue.** The worker asks for them at an endpoint of
  their own. They do not wait behind a render, and a version from before never meets a
  kind of job it does not know.
- **A cover follows its video.** Where `can.cover` is `upload` (YouTube), `cover` gives an
  address for the bytes once the video is there. A post never waits for its cover, and a
  cover that fails stops nothing.
- **YouTube gets no hour with the film.** It is private first; `change` gives it the hour
  when it is there and everything was checked again. A video whose id got lost can then
  never go public by itself.
- **`publish` is asked twice for the same video, never for a second one.** The contract
  asks of every platform that this gives one post.
- **Problems are a fixed list,** never a platform's own words, which could hold a
  token or a link.
- **Access is sealed in the row it belongs to:** AES-256-GCM from Node, a random
  nonce, the version of the key, and the row's id as additional data. The key comes
  from the environment.
- **`post` grows, no second table.** `state` is `hand` for every post there is, and
  `posted_at` stays the only place that says it is out. The story is a list on the
  post, as it is short and goes with it.
- **Facebook is read now and offered by the next release,** as in ADR-M19. It is in
  `Platform`, but `ChannelSave` refuses it and the form does not show it
  (`CHANNEL_PLATFORMS`). It has no safe zone, so it changes no margins.
- **Simulated platforms are switched on by name.** With Telegram or real storage set,
  the Studio then does not start.

## Alternatives

- **One call to post.** Simpler, but after a lost answer nobody could tell whether
  the video is online.
- **Films through the Studio.** Breaks TC-6. **Tokens to the worker:** breaks the rule
  that it holds no credentials of the Studio (TC-3).
- **Offering Facebook at once.** Going back one version would then meet a channel that
  it cannot show, and could not lay out its next video.

## Consequences

- The version before works on the new database: every column is new and has a default.
- #366 or #367 adds Facebook to `CHANNEL_PLATFORMS`, no earlier than the release after
  this one. A text for Facebook in a publish pack (#367) comes in one step: its key
  is left out where there is none, so the version before reads every pack but those with
  one. It shows such a pack as plain data, without its downloads, and loses nothing.
- **Before going back from a version that posts, stop all posting.** An older one
  would move a video in the calendar without telling YouTube.
- Without the key, or with another one, the owner signs in again. Nothing else is lost
  but an upload that was under way.
- A real platform must show in its contract tests that `publish` twice is one
  post, that `look` says `gone` only when it is sure, and that a take-back never
  deletes what the public sees already.
- An upload whose answer got lost can stay in YouTube Studio as a private video.

## Note (V13-12, #428): the channel's list decides

An account says where the Studio _can_ post, `channel.platforms` where the channel
_does_. Until now an account was enough, so a channel set to Facebook alone was planned on
Instagram and YouTube too. The owner decided: a platform that is not on the list gets
nothing, whatever is connected (FR-PO-12).

- **One place says where a video goes:** `whatGoes`. Planning, the hour a finished video
  takes, the one yes, the calendar and the messages all read it. The texts of a pack follow
  the same list.
- **Taking a platform off stops its open posts in the same transaction**
  (`posting/platform-list.ts`). The locks are those of ADR-M24 with the channel's row first, as
  when an account is disconnected: channel, videos by id, `channel_posting`, posts. Whoever
  plans, says yes or sends holds `channel_posting` while it reads the list, so it comes before
  the change and is stopped, or after it and sees it. A post planned between the look for the
  videos and that lock would need a video locked out of order: the change then starts again.
- **Stopped means what the owner's Stop means:** the yes and the message are over, a video
  that waits at a platform is taken back with the same tries and the same "stuck" message. One
  planned by hand is nowhere yet, so it leaves the calendar.
- **Asked again at the moment of sending:** in the claim, right before `publish` and
  `schedule`, and before a film is handed to a worker. A call already being made is not cut: a
  look says what became of it. The claim also stops what a version before planned off the
  list, and the owner gets a notice.
- **Back on the list, nothing comes back by itself.** The owner lets a post go out again.
- **A save says what was changed, not how the list should be.** Another window, the phone or
  Accounts can have changed the list since a page was loaded, and its old list would bring a
  platform back without a word. So the page sends what was added and taken off, and the server
  applies that to the list as it is, under the channel's row. A page from before this rule is
  told to load again when its list is another one. The other settings still replace each other.
- **An old question about a platform off the list** is not asked any more. A press on it in
  Telegram is answered, and the other platforms of that message are posted.
- **An account elsewhere stays connected** and says that it gets nothing, with a button that
  adds its platform. A sign-in asks, and ticks nothing by itself.

Rejected: disconnecting the account with its platform (its numbers and its sign-in would be
lost), and adding a platform to the list when an account is connected (one sign-in with Meta
brings two, and the owner may want one).
