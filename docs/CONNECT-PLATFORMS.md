# Connect Instagram, Facebook and YouTube

For the owner, for the test in #374. You make two apps, one at Meta and one at Google. Each
gives two values, which go into Infisical. Then you sign in from the Studio.

The names of buttons are those in the companies' help pages on 2026-12-28. A name with
"(check)" was not in them: if it differs, take the nearest one and note it in #374. Both
companies move buttons often.

**Never paste a secret in a chat, an issue or a file.** Only in Infisical.

## Before you start

1. **Instagram** is a professional account (business or creator).
2. It is connected to a **Facebook Page** that you manage.
3. Your **YouTube channel** exists, and you know which Google account owns it.
4. Use a test channel in the Studio first, with a video you do not mind being public.
5. Sit at the computer the Studio runs on, at `http://localhost:8080`. The sign-in comes back
   to that address, so it does not work from the phone.

## Part 1: Meta, for Instagram and Facebook

1. Open <https://developers.facebook.com/apps/creation/>. Register as a developer if it asks.
2. **App details**: a name (not "Instagram" or "Facebook" in it) and your contact address. **Next**.
3. **Use cases**: choose the one for managing messaging and content on Instagram and the one for
   managing a Page (check). **Next**.
4. **Business**: "I don't want to connect a business portfolio yet." **Next**.
5. **Requirements**: read, **Next**. **Overview**: **Go to dashboard**.
6. In the left menu, **Use cases**. Open each one, and press **Add** next to each of these:
   - to post on Instagram: `instagram_basic`, `instagram_content_publish`, `pages_show_list`,
     `pages_read_engagement`
   - to post on Facebook: `pages_manage_posts`
   - for the numbers: `instagram_manage_insights`, `read_insights`, `pages_manage_engagement`

   Each should say "Ready for testing".

7. Find the settings of **Facebook Login** (or **Facebook Login for Business**), **Client OAuth
   Settings**. In **Valid OAuth Redirect URIs** write exactly, and save:

   ```text
   http://localhost:8080/api/accounts/back
   ```

   In Development mode Meta may say that `localhost` is allowed already. That is fine.

8. Leave the app in **Development mode** for now.
9. If the dashboard only offers **Facebook Login for Business**, make a **configuration** there:
   a **User access token**, with the permissions of step 6. Its number is `META_LOGIN_CONFIG_ID`.
10. In the app's basic settings (check) are the **App ID** and the **App Secret**.

## Part 2: Google, for YouTube

1. Open <https://console.cloud.google.com> and make a new project.
2. In the **API Library**, choose **YouTube Data API v3** and press **Enable**. Do the same with
   **YouTube Analytics API**.
3. On the **Branding** page, give an **App name** and a **User support email**.
4. On the **Audience** page, choose **External**, then press **Publish app**, so that the status is
   **In production**. In "Testing", the sign-in would end after 7 days.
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
of the two, it does not start, and the log names the missing one. Then restart the Studio as usual.

**Before the restart, press "Stop all posting" on the calendar.** So nothing goes out before you say so.

## Part 4: Sign in

1. In the Studio: the test channel, **Accounts**. It must say "Real accounts".
2. **Connect** next to Instagram, **Go to sign-in**, **Continue**, **Open the Facebook window**.
3. Choose your Page **and** your Instagram account, and leave every permission on.
4. Go back to the Studio. Choose the Page, **Use this one**.
5. The same with YouTube. Google warns that it has not verified the app: it is yours, so go on
   (**Advanced**, then the link to the app) (check). Leave every box ticked. If you have several
   channels, choose the right one in Google's window.

| What you see                       | What to do                                                                      |
| ---------------------------------- | ------------------------------------------------------------------------------- |
| "No Facebook Page came back"       | You manage none, or did not choose it in the window. Try again and choose it    |
| "Instagram is missing"             | Make the account professional, connect it to the Page, try again                |
| "Sign-in failed"                   | Try again. If it stays: the App Secret or the address of step 7 is not the same |
| "This sign-in is over"             | It took over 15 minutes, or the Studio restarted. Start again                   |
| YouTube wants a sign-in every week | The app is still in "Testing": Part 2, step 4                                   |

## Part 5: The test, in this order

Do each step for one platform, write what happened in #374, and only then go to the next. The list
of open questions is in [ADR-M23](adr/0023-real-platforms.md).

1. **Accounts**: are the names right? Did the pictures come?
2. Set the test channel to "wait for my yes". Plan one short video (under 90 seconds). Lift "Stop all posting".
3. **YouTube**: the video must be in YouTube Studio as private, with its hour. Move it, change its
   title, then stop it: it must be gone there. Plan it again and let it go out.
4. **Instagram** and **Facebook**: say yes, and wait for the hour. Look at the post, its text, its
   cover (Facebook chooses its own), the "made with AI" label and the link in the Studio.
5. Look from a phone that is **not** signed in to your account: can others see it? While the Meta app is
   in Development mode, they may not. Then publish the Meta app (check), look again, and check in
   the Studio that the account is still connected.
6. Delete one of the test posts on the platform. The Studio must not send it again.
7. The next day, compare the numbers in the Studio with those in each app, above all the average
   watch time.

## If something goes wrong

- **Stop at once:** "Stop all posting" on the calendar.
- **Take the Studio off the platforms:** remove the keys from Infisical and restart. Videos that YouTube has
  with an hour still go out: stop them first, or remove them in YouTube Studio.
- **An account is lost while a video is there:** Accounts, **Disconnect**. The Studio names each video,
  its hour and where to remove it, and then lets you **Disconnect anyway**.
- **A secret was seen by somebody:** make a new one on the same page, put it in Infisical, restart.
