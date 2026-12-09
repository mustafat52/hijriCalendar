-- =====================================================================
-- Hijri Reminders: run the reminder check every 15 minutes
-- Run this ONCE in the Supabase SQL Editor, AFTER you have deployed to Vercel.
-- 1. Replace YOUR-APP.vercel.app with your real Vercel address.
-- 2. Replace YOUR_CRON_SECRET with the same CRON_SECRET you set in Vercel.
-- Do not save the real secret in this file or commit it to GitHub.
-- =====================================================================

create extension if not exists pg_cron;
create extension if not exists pg_net;

select cron.schedule(
  'hijri-send-reminders',
  '*/15 * * * *',
  $$
  select net.http_post(
    url     := 'https://YOUR-APP.vercel.app/api/send-reminders',
    headers := jsonb_build_object(
                 'Content-Type', 'application/json',
                 'x-cron-secret', 'YOUR_CRON_SECRET'),
    body    := '{}'::jsonb
  );
  $$
);

-- Handy checks:
--   select * from cron.job order by jobid;                                  -- is it scheduled?
--   select * from cron.job_run_details order by start_time desc limit 5;    -- did it run?
--   select id, status_code, content from net._http_response order by created desc limit 5;  -- what did the app answer?
-- To stop it:  select cron.unschedule('hijri-send-reminders');
