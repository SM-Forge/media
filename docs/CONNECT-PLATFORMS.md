# Connect Instagram, Facebook, YouTube and TikTok

For the owner, for the test in #374. You make two apps, one at Meta and one at Google. Each
gives two values, which go into Infisical. Then you sign in from the Studio.

The names of buttons are those in the companies' help pages on 2026-12-28. A name with
"(check)" was not in them: if it differs, take the nearest one and note it in #374. Both
companies move buttons often.

**Never paste a secret in a chat, an issue or a file.** Use Infisical for app secrets. Paste a Buffer key only in the Studio.

## TikTok through Buffer

The switch is off by default (`TIKTOK_BUFFER`). With it on, the Studio posts and reads the numbers.

1. Connect your TikTok account in Buffer. Open [Settings → API](https://publish.buffer.com/settings/api).
   Create a personal API key just for the Studio. An App Client cannot read post numbers.
   Allow account access (`account:read`), posts (`posts:read`, `posts:write`),
   media (`assets:read`, `assets:write`) and post metrics (`insightsRead`).
   Copy the key. Buffer's [guide](https://developers.buffer.com/guides/authentication.html)
   gives the settings path but does not name every button.
2. On your phone or computer open the production Studio over HTTPS. On the channel's
   **Accounts** page, press **Connect** under **TikTok**. Paste into **Buffer API key**
   and press **Check key**. The box clears. The Studio reads accounts and asks for
   one post with its numbers. It checks media access if that post has a media ID.
   It also requests three days of totals to check permission even without posts. Nothing is uploaded or posted.
3. Pick one account. If TikTok is missing from this channel's list, tick
   **Add TikTok to the list** if you want videos to go there. Press **Use this one**,
   then **Close**. Existing hand posts stay yours. From then on the Studio posts the videos
   you plan there, at their hour. For a post by hand, paste its full link in the calendar, with `/video/` in it:
   a short link (`vm.tiktok.com`) cannot be matched. The first numbers can take a day.
   While a post is on its way, Buffer shows a hidden draft that begins with "Hidden draft of the
   Studio". Leave it alone: one that you plan or send there yourself is yours, and the Studio asks you about it.
4. On another channel press **Connect** under **TikTok**, then **Use the key of**
   the first channel. You can pick the same account again.
5. To change the key press **Replace the key**, check the new key and choose the
   account for this channel. Every channel sharing that key changes with it where the new key
   reaches its account. The Studio names the channels that kept the old key.
   Buffer's free plan allows one key. Regenerating it revokes the old one immediately,
   even if the Studio cannot use its replacement. Check every channel afterwards.
6. If Buffer loses the account, reconnect TikTok there and press **Check again**
   here. If Buffer refuses the key, replace it. To remove it from this channel,
   press **Disconnect** and confirm. To stop it working everywhere, go back to
   **Settings → API** in Buffer and revoke the key. This affects all its users.

## Before you start with Meta and Google

1. **Instagram** is a professional account (business or creator).
2. It is connected to a **Facebook Page** on which **you yourself** have a role with full control.
   A role that you only have through a **Business portfolio** (Business Manager) is not enough:
   Meta then wants ads permissions too, which the Studio does not ask for. Look in the Page's own
   settings, under the people with access to it (check): your name must be there. If it is not, add it.
3. Your **YouTube channel** exists, and you know which Google account owns it.
4. Use a test channel in the Studio first, with a video you do not mind being public.
5. Sit at the computer the Studio runs on, at `http://localhost:8080`. The sign-in comes back
   to that address, so it does not work from the phone.

## Part 1: Meta, for Instagram and Facebook

1. Open <https://developers.facebook.com/apps/creation/>. Register as a developer if it asks.
2. **App details**: a name (not "Instagram" or "Facebook" in it) and your contact address. **Next**.
3. **Use cases**: choose the one for managing messaging and content on Instagram and the one for
   managing a Page (check). **Next**.
4. **Business**: "I don't want to connect a business portfolio yet." **Next**. Also when your Page
   belongs to a portfolio: the app does not need to. If Meta insists, choose the portfolio that owns the
   Page. It need not be verified for your own accounts.
5. **Requirements**: read, **Next**. **Overview**: **Go to dashboard**.
6. In the left menu, **Use cases**. Open each one, and press **Add** next to each of these:
   - to post on Instagram: `instagram_basic`, `instagram_content_publish`, `pages_show_list`,
     `pages_read_engagement`
   - to post on Facebook: `pages_manage_posts`
   - for the numbers: `instagram_manage_insights`, `read_insights`, `pages_manage_engagement`
   - so that Meta shows a Page that belongs to a Business portfolio: `business_management`
   - because Meta adds it by itself to `instagram_basic`: `pages_read_user_content`. Without it the
     sign-in stops at "Invalid Scopes: pages_read_user_content". It is with the Page use case

   Each should say "Ready for testing".

7. Find the settings of **Facebook Login** (or **Facebook Login for Business**), **Client OAuth
   Settings**. In **Valid OAuth Redirect URIs** write exactly, and save:

   ```text
   http://localhost:8080/api/accounts/back
   ```

   In Development mode Meta may say that `localhost` is allowed already. That is fine. Once the app is
   Live, `http://localhost` is not allowed any more: see "Signing in again later".

8. Leave the app in **Development mode** for now. This hides your posts on **Facebook** only: what
   is posted to **Instagram** is public at once (seen on real accounts on 2026-12-29).
9. If the dashboard only offers **Facebook Login for Business**, make a **configuration** there:
   a **User access token**, with the permissions of step 6. Its number is `META_LOGIN_CONFIG_ID`.
10. In the app's basic settings (check) are the **App ID** and the **App Secret**.

## Part 2: Google, for YouTube

1. Open <https://console.cloud.google.com> and make a new project.
2. In the **API Library**, choose **YouTube Data API v3** and press **Enable**. Do the same with
   **YouTube Analytics API**.
3. On the **Branding** page, give an **App name** and a **User support email**.
4. On the **Audience** page, choose **External** and leave the status on **Testing**. Under **Test
   users**, add the Google account you sign in with. This works at once, but the sign-in ends after
   **7 days**, and you sign in again from the Studio: see "Signing in again later".
   - To make it last, press **Publish app**, so that the status is **In production**. Google then
     first wants a public **home page** and a **privacy policy** on the **Branding** page. After that,
     sign in once more: a sign-in made in "Testing" still ends.
   - Google's **Personal** mode takes only the account that made the app. It refused a channel with
     `client_user_mismatch`.
5. On the **Clients** page: **Create client**, type **Desktop app**, a name, **Create**.
6. Keep the **Client ID** and the **Client secret**. The secret is shown only now.

A Desktop app has no list of addresses. If Google later says `redirect_uri_mismatch`, make a client
of the type **Web application** with the address of Part 1, step 7 under **Authorized redirect
URIs**, and use its two values.

## Part 3: Infisical

Project `media`, environment `dev`, folder `/media-studio`:

| Key                    | Value                                                           |
| ---------------------- | --------------------------------------------------------------- |
| `POSTING_TOKEN_KEY`    | Only if it is not there: see [ENV.template.md](ENV.template.md) |
| `META_APP_ID`          | The App ID                                                      |
| `META_APP_SECRET`      | The App Secret                                                  |
| `META_LOGIN_CONFIG_ID` | Only with Part 1, step 9                                        |
| `GOOGLE_CLIENT_ID`     | The Client ID                                                   |
| `GOOGLE_CLIENT_SECRET` | The Client secret                                               |

You can do one company first: the Studio switches on only what has both its values. With only one
of the two, it does not start, and the log names the missing one.

**First press "Stop all posting" on the calendar.** So nothing goes out before you say so.

Then start the Studio again with the command that reads Infisical, in the folder of this repository:

```sh
infisical run --env=dev --path=/media-studio -- \
  docker compose -f compose.yaml -f compose.r2.yaml up -d --wait
```

Do this after **every** new or changed key: the Studio reads them only at its start.
`docker restart`, `docker compose restart` or the button in Docker is **not** enough: the container keeps
the keys it was made with.

## Part 4: Sign in

1. In the Studio: the test channel, **Accounts**. It must say "Real accounts".
2. **Connect** next to Instagram, **Go to sign-in**, **Continue**, **Open the Facebook window**.
3. Choose your Page **and** your Instagram account, and leave every permission on.
4. Go back to the Studio. Choose the Page, **Use this one**.
5. The same with YouTube. Google warns that it has not verified the app: it is yours, so go on
   (**Advanced**, then the link to the app) (check). Leave every box ticked. If you have several
   channels, choose the right one in Google's window.

| What you see                       | What to do                                                                                                                                                                               |
| ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "No Facebook Page came back"       | You manage none, or did not choose it in the window, or it belongs to a Business portfolio and `business_management` (Part 1, step 6) or the portfolio itself was not allowed. Try again |
| "Instagram is missing"             | Make the account professional, connect it to the Page, try again                                                                                                                         |
| "Sign-in failed"                   | Try again. If it stays: the App Secret or the address of step 7 is not the same                                                                                                          |
| "This sign-in is over"             | It took over 15 minutes, or the Studio restarted. Start again                                                                                                                            |
| YouTube wants a sign-in every week | The app is still in "Testing": Part 2, step 4                                                                                                                                            |
| `client_user_mismatch` from Google | The app takes only the account that made it: choose **External** and add your account as a test user, Part 2, step 4                                                                     |
| Google says that access is blocked | The app is in "Testing" and this Google account is not under **Test users**                                                                                                              |
| "does not let the Studio post"     | Your role on the Page comes from a Business portfolio: see "Before you start"                                                                                                            |

**Is it a Page of a Business portfolio?** Open the Page's settings and look at who has access to it: a
portfolio is named there as the owner (check). Or look in <https://business.facebook.com/settings>, under
**Accounts**, **Pages** (check): the Pages in that list belong to the portfolio. Such a Page comes back
only when `business_management` is on the app and you leave it, and the portfolio, ticked in
Facebook's window.

### Signing in again later

**YouTube, with the app in "Testing":** every 7 days. Where Google names the end, **Accounts** shows it,
and the Studio warns you two days before, there, in the notification centre and in Telegram. A post
planned for later than that says so too. Press **Renew access**, or **Sign in again** once it has
ended. Nothing needs to be stopped for it. An account that was connected before the Studio knew this gets its
end at the next daily check, if Google names it there; if not, sign in once more.

**Instagram and Facebook:** Meta lets a **Live** app send you back only to an https address, and the Studio is at
`http://localhost`. The access to a Page has no end date, so this is rare: a new password, or a new
account. When it is needed:

1. Press "Stop all posting": what is posted to Facebook in Development mode is seen by nobody
   without a role on the app until it is Live again. Instagram posts are public in both modes.
2. In the App Dashboard, at the top, switch the app back to **Development** mode.
3. Sign in from the Studio, as above.
4. Switch the app to **Live** again, then lift "Stop all posting".

The other way is an https address for the Studio, in `POSTING_SIGN_IN_URL` and in Part 1, step 7.
Google allows `localhost` for a Desktop app at any time.

## Part 5: The test, in this order

Do each step for one platform, write what happened in #374, and only then go to the next. The list
of open questions is in [ADR-M23](adr/0023-real-platforms.md).

1. **Accounts**: are the names right? Did the pictures come?
2. **What goes to Instagram is public at once**, although the Meta app is in Development mode: plan
   only a video that everybody may see. Set the test channel to "wait for my yes". Plan one short
   video (under 90 seconds). Lift "Stop all posting".
3. **YouTube**: the video must be in YouTube Studio as private, with its hour. Move it, change its
   title, then stop it: it must be gone there. Plan it again and let it go out. If the page of the post says
   that the film does not get to YouTube, look in the worker's log for "upload failed": `HTTP 401` or
   `HTTP 403` means that YouTube wants an access with the bytes. Note it in #374 and stop there.
4. **Instagram** and **Facebook**: say yes, and wait for the hour. Look at the post, its text, its
   cover (Facebook chooses its own), the "made with AI" label and the link in the Studio.
5. Look from a phone that is **not** signed in to your account. The **Instagram** post is there
   already. While the Meta app is in Development mode, nobody without a role on the app sees the
   **Facebook** post. Then switch the app to **Live** at the top of the App Dashboard: now the Facebook
   posts become visible too, **the test posts included**, so delete those you do not want first. Look
   again, and check in the Studio that the account is still connected.
6. Delete one of the test posts on the platform. The Studio must not send it again.
7. The next day, compare the numbers in the Studio with those in each app, above all the average
   watch time.

## If something goes wrong

- **Stop at once:** "Stop all posting" on the calendar.
- **Take the Studio off the platforms:** remove the keys from Infisical and start it again as in Part 3. Videos that YouTube has
  with an hour still go out: stop them first, or remove them in YouTube Studio.
- **An account is lost while a video is there:** Accounts, **Disconnect**. The Studio names each video,
  its hour and where to remove it, and then lets you **Disconnect anyway**. It sends no second one
  before you answer on the page of the post: **I removed it there**, or, ten minutes after its hour at the
  earliest, **It is not there**.
- **A secret was seen by somebody:** make a new one on the same page, put it in Infisical, start the Studio again as in Part 3.
