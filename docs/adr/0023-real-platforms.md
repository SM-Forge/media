# ADR-M23 — The real platforms: what their documents say, and what they do not

- **Status:** Accepted (V13-9, #373). To be confirmed with real accounts in #374
- **Requirements:** FR-PO-1, FR-PO-2, FR-PO-5 to FR-PO-9, FR-ST-1, TC-3, TC-6, NFR-5

## Context

Instagram, Facebook Pages and YouTube now stand behind the interface of
[ADR-M20](0020-platforms-behind-one-interface.md). They were built from the public
documents alone, read on **2026-12-28**: no account, no app and no call to a platform.
The tests run against a local server that answers as documented, and does the worst
where the documents are silent (`test/helpers/fake-platforms.ts`).

## Decision

- **Instagram through Facebook.** One sign-in, one app and one lasting access cover the
  Page and its Instagram account. Meta now recommends "Unified Login" for new apps, but
  that does not post to a Page.
- **Graph API v27.0, pinned.** A new version is a change with its own tests.
- **The access of a Page is stored, not that of the person.** It has no end date and
  reaches one Page. For YouTube it is the refresh token; the access of an hour stays in
  memory.
- **Every call to the Graph API is signed** (`appsecret_proof`), with the access in a
  header. **Two requests of Meta's sign-in are the exception:** the exchange of the code
  and the one for a long-lived access are documented as a GET with the app secret and the
  code, or the short access, in the address ("Manually Build a Login Flow", "Long-Lived
  Access Tokens"). No page allows a body or a header there. So the Studio does as
  documented, and no address of a request is ever part of an error, a log or an event:
  tests cut off and refuse both requests and search all three. Google takes all of it in
  the body.
- **Sign-in.** `state` is random and good once, for 15 minutes; Google gets PKCE as well,
  which Meta does not document for this flow. The code is exchanged once, by the Studio,
  and what came of it waits in memory for the owner's choice. The route the companies
  send back to is not logged and moves on to an address without the code. The way back
  is `http://localhost:<port>/api/accounts/back`: the Studio opens no port. Google allows
  that for a Desktop app ("OAuth 2.0 for Mobile & Desktop Apps"), Meta only while the app
  is in Development mode (developer blog, 2018-06-08).
  `POSTING_SIGN_IN_URL` is there for the day an https address is needed.
  `state` is not bound to one browser: accepted, as the Studio has no login and no public port.
- **Never twice.**

  | Platform  | What says for sure that it is out                             | Asked before every `publish` | Same call again                                                               |
  | --------- | ------------------------------------------------------------- | ---------------------------- | ----------------------------------------------------------------------------- |
  | Instagram | `status_code` of the container: `PUBLISHED`                   | yes                          | Same container. Whether a second `media_publish` is refused is not documented |
  | Facebook  | `publishing_phase` of the video                               | yes                          | Same video id. Whether a second `finish` is harmless is not documented        |
  | YouTube   | `privacyStatus` of the video, which has its id from the start | yes                          | It sets a state, so it cannot make a second video                             |

  None documents a key against repeats. `look` says `gone` only with proof: an expired
  container or session, a video YouTube leaves out, or a whole list of the account
  without it. What cannot be read is `unknown`, and the owner is asked.

- **A take-back on YouTube is a delete, so it is done in steps:** remove the hour, look
  again, and delete only a video that is private and has no hour, before that hour has
  come. It starts, as a change of the hour does, only with 60 seconds left: a call may
  last 30. YouTube can still show the old hour after it was removed (seen in #374: at the first
  look, not a minute later). Then nothing is deleted: the Studio looks again for two minutes,
  removes the hour once more, and only then tells the owner.
- **YouTube is always told `private`.** Left out, the default is public, and since
  2026-11-02 that holds for apps that were not audited, too.
- **A video that has just arrived may be missing from YouTube's lists.** For 10 minutes
  that is "wait", not "gone": else it would be sent a second time.
- **Facebook's `publish_status`.** `error` is a refusal. `published` next to a phase that
  is not finished is explained on no page: the Studio waits, and after the channel's
  limit it asks the owner.
- **The bytes go without an access.** The examples of "Resumable Uploads" send an
  `Authorization` with them, and no page says whether the address alone is enough. Google
  documents no access for one upload only: any that the worker could be given can upload,
  change or delete other videos. So the worker gets the address and nothing else (TC-3).
  Should YouTube refuse that, nothing goes out: the worker tries on, the story of the post
  says after three times that the film does not arrive, and after the channel's limit the
  owner decides.
- **A role on the Page from Business Manager** also needs `ads_management` or `ads_read`
  ("Content Publishing"). The Studio does not ask for them: they reach the owner's ads.
  The guide asks for a role of one's own on the Page, and the account says so when Meta
  refuses.
- **No cover for Facebook.** It takes one only as bytes together with the access of the
  Page. The Studio sends no bytes (TC-6) and the worker gets no access (TC-3). Facebook
  chooses a picture, and the story of the post says so.
- **Numbers never cost the posting.** A missing permission for numbers is `refused` for
  that number or that reading; only posting itself needs its permissions.
- **Disconnect anyway.** With a lost account nobody can take its videos back. The owner
  sees each one, its hour and the place to remove it, and can then disconnect. A
  video that may go or be online is asked about before anything is sent again, whether it
  was stopped or not. The post keeps the hour it has there: until ten minutes after it
  "it is not there" is refused, as it proves nothing. "I removed it there" always counts.
- **Each company switches on with its own two keys.** Without them the Studio is as
  before. Half a pair, or keys next to the simulator, and it does not start.

## What the documents leave open, for #374

Until #374 the Studio does what the last column says.

| Open                                                                                                                                                   | Until then                                                                                     |
| ------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- |
| Meta: does an access from Development mode last after the app is Live?                                                                                 | Assumed; the test in #374 checks it                                                            |
| Meta: publishing an app without App Review, for one's own accounts. Pages differ                                                                       | Standard Access is documented as enough for one's own accounts                                 |
| Instagram: which access publishes (a table says the Page's, the reference the person's)                                                                | The Page's                                                                                     |
| Instagram: 50 or 100 posts a day (two pages)                                                                                                           | 50                                                                                             |
| Instagram: a second `media_publish` of one container                                                                                                   | Never made while its status is `PUBLISHED`                                                     |
| Instagram: no way from a container to its post                                                                                                         | Found by account, time and words; else the link goes to the profile                            |
| Instagram: units of the average watch time and the skip rate                                                                                           | Thousandths of a second; above 1 a percentage, up to 1 a share                                 |
| Facebook: a second `finish`; how long an accepted reel can look unposted                                                                               | An accepted one is waited for, for an hour, while the Studio runs                              |
| Facebook: moving or taking back a planned video, and its cover while planned                                                                           | It is sent at its hour, never planned there                                                    |
| Facebook: the longest text                                                                                                                             | No limit; a refusal says "the text" or "no reason given"                                       |
| Facebook: is the list of reels readable (the guide says yes, the reference no)                                                                         | If not, a video that cannot be read is `unknown`                                               |
| Facebook: the form of the link, the names in the actions and the scale of the curve                                                                    | `/reel/<id>`; `comment*` and `share*`; above 10 a percentage                                   |
| Facebook: whether an R2 link meets its rule for the host (see Limits)                                                                                  | A refusal is "the film"                                                                        |
| YouTube: are bytes without an `Authorization` taken?                                                                                                   | Sent without, see above                                                                        |
| YouTube: how long a new video can be missing from its lists                                                                                            | 10 minutes                                                                                     |
| YouTube: thumbnails through a resumable session; how long a session lives                                                                              | Tried; a cover that fails stops nothing, a session that ended starts anew                      |
| YouTube: taking back a planned video without deleting it                                                                                               | Its hour can be removed, but a private copy would stay: it is deleted                          |
| Google: `refresh_token_expires_in` is documented for access given for a time, and at the sign-in only. Does an app in "Testing" name it, or a renewal? | Read in both; without it no end is shown, and the account asks for a new sign-in once it ended |
| All: may a page in the browser read the profile picture?                                                                                               | If not, the account has no picture, and the owner can upload one                               |
| Meta: the pages on rate limits and on error handling were not online                                                                                   | `Retry-After`, else an hour                                                                    |

## Limits

- Posts in 24 hours: Instagram 50, Facebook 30. YouTube: 100 uploads a day for the app,
  and 10 000 units for the rest; a post with its hour and its cover uses a little over 100, a look 1 or 2.
- Film: Instagram 3 s to 15 min and 300 MB; Facebook 3 to 90 s; Shorts up to 3 min.
- The link to a film lives 15 minutes. Instagram asks to look for 5 minutes at most, and
  Facebook's fetch gets 5.
- Facebook refuses a film whose host does not let `facebookexternalhit/1.1` in by its
  `robots.txt` ("Reels Publishing API").
- Meta's Development mode: `http://localhost` works. What is posted to Facebook is seen only
  by people with a role on the app, and becomes visible to all once the app is Live
  ("App Modes"). What is posted to Instagram is public at once (corrected 2026-12-29, seen
  on real accounts; this said "hidden" for both).
- YouTube: since 2026-11-02 uploads from projects without an audit are no longer forced
  to stay private ("Revision History").
- Google: a sign-in that is not used for 6 months ends ("Using OAuth 2.0 to Access Google
  APIs"); the daily check of the account uses it.
- Google: with the app in "Testing" the sign-in ends after 7 days. Publishing it needs a home page
  and a privacy policy (#374). "In production" without
  verification, a warning is shown at the sign-in, and 100 new people can sign in.

## Where it is written

Meta, `developers.facebook.com/documentation`: "Graph API Changelog", "Manually Build a
Login Flow", "Facebook Login for Business", "Long-Lived Access Tokens", "Login Security",
"App Modes", "Access Levels", "User Accounts"; "Instagram Platform Overview", "Content
Publishing", "IG User Media", "IG Container", "IG User Media Publish", "IG Media",
"Instagram Media Insights", "Error Codes"; "Reels Publishing API", "Page Video Reels",
"Video", "Video Thumbnails", "Video Insights". `http://localhost`: the developer blog,
2018-06-08.

Google: `developers.google.com/youtube` (videos, thumbnails, channels, "Errors",
"Revision History", "Resumable Uploads", "Quota Calculator", "Reports: Query"),
`developers.google.com/identity/protocols/oauth2` (and `/native-app`, `/web-server`),
`support.google.com/cloud` ("Manage App Audience", "Manage OAuth Clients", "Unverified
apps"), `support.google.com/youtube/answer/15424877`.

## Alternatives

- **An SDK of the companies.** New dependencies (TC-7) for a dozen calls, and their errors
  carry addresses and access.
- **Facebook's own planning.** Documented, but with no way back: a Stop would not work.
- **The worker posts.** It would need the access (TC-3).

## Consequences

- A post can still be doubled only where a company does twice what it was asked once,
  after an answer that got lost and a status that is still "not published" two minutes
  later (Instagram, Facebook), or when the owner says "it is not there" or "I removed it"
  and it is there.
- A public YouTube video could be deleted only if the request that removes its hour
  arrived there more than 30 seconds after its own time limit.
- An upload whose answer got lost can stay in YouTube Studio as a private video.
- A restart forgets a sign-in that is under way: the owner starts it again.
