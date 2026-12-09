# Hijri Reminders: setup guide

Everything runs on free plans: **Supabase** (database + sign-in), **Vercel** (website + the function that sends reminders).

## Project layout

```
hijri-reminders/
  public/            the app (this folder is what Vercel serves)
    config.js        <- you edit this (3 public values)
  api/send-reminders.js   sends the push notifications (Vercel function)
  supabase/schema.sql     run once in Supabase
  supabase/cron.sql       run once in Supabase, after the first deploy
  package.json, vercel.json
```

## 1. Supabase

1. Create a project at supabase.com (pick a region close to you, e.g. Mumbai).
2. **SQL Editor, New query**: paste all of `supabase/schema.sql`, click Run.
3. **Authentication, Sign In / Providers, Email**: turn **off** "Allow new users to sign up" (so only people you add can get in). Email confirmation does not matter for users you add yourself.
4. **Authentication, Users, Add user, Create new user**: enter the email and a password, and tick **Auto Confirm User**. Do this once for each person (each person gets their own private list).
5. **Project Settings, API**: copy the **Project URL** and the **anon / publishable key**. Also note the **service_role / secret key** (secret: only ever goes into Vercel, step 3).

## 2. Keys for push notifications

On your computer, in the project folder:

```
npm install
npx web-push generate-vapid-keys
```

You get a **Public Key** and a **Private Key**. Keep the private key secret.

Now open `public/config.js` and fill in:

```js
SUPABASE_URL:      'https://xxxx.supabase.co'
SUPABASE_ANON_KEY: 'the anon / publishable key'
VAPID_PUBLIC_KEY:  'the Public Key from the step above'
```

These three are public by design and safe to commit to GitHub.

## 3. Vercel

1. Push the project to GitHub and import it in Vercel. Framework preset: **Other**. Leave Build Command and Output Directory empty (`vercel.json` already points to `public`).
2. **Settings, Environment Variables**, add all six:

| Name | Value |
|---|---|
| `SUPABASE_URL` | the Project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | the service_role / secret key |
| `VAPID_PUBLIC_KEY` | the Public Key |
| `VAPID_PRIVATE_KEY` | the Private Key |
| `VAPID_SUBJECT` | `mailto:you@yourmail.com` |
| `CRON_SECRET` | any long random text you make up |

3. Deploy (or Redeploy after adding the variables). Note your address, e.g. `https://hijri-reminders.vercel.app`.

## 4. Start the reminder check (every 15 minutes)

Open `supabase/cron.sql`, replace `YOUR-APP.vercel.app` and `YOUR_CRON_SECRET` (same value as in Vercel), then paste it into the Supabase SQL Editor and Run. Do not save the real secret back into the file.

## 5. On the phone

1. Open your Vercel address in Chrome and sign in.
2. Chrome menu, **Add to Home screen / Install app**.
3. Open the installed app, **Settings, Turn on notifications**, allow.
4. Tap **Send a test**. A notification should arrive within a few seconds, even if you close the app.

Reminders go out at the time chosen in Settings (in the phone's time zone), on the days chosen there (on the day, 1 day before and so on). Each reminder is sent only once.

## If something does not work

- **Test button says nothing arrives**: check the six Vercel variables and redeploy; make sure notifications are allowed for the site in Chrome.
- **Reminders do not arrive at the set time**: in the Supabase SQL Editor run
  `select * from cron.job_run_details order by start_time desc limit 5;` (did it run?) and
  `select id, status_code, content from net._http_response order by created desc limit 5;` (what did the function answer? 401 means the secret differs between cron.sql and Vercel).
- **Sign-in says wrong password**: reset it in Supabase, Authentication, Users.
- **Change the reminder time or days**: in the app, Settings (saved online straight away).
- **A new person**: add them in Supabase, Authentication, Users (step 1.4). They install the app and sign in with their own details.

## Privacy

Every row is protected by Row Level Security: a signed-in person can only read and change their own reminders. The service_role key lives only in Vercel and is never sent to phones.
