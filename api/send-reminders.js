/* Vercel serverless function: sends Hijri reminders as push notifications.
 *
 *  - Cron mode:  POST with header  x-cron-secret: <CRON_SECRET>   (called by Supabase pg_cron every 15 min)
 *  - Test mode:  POST {"test": true} with  Authorization: Bearer <user access token>  (the "Send a test" button)
 *
 * Environment variables (Vercel -> Project -> Settings -> Environment Variables):
 *   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT, CRON_SECRET
 */
const H = require('../public/shared.js');   // same calendar maths as the app

const DEFAULTS = { time: '09:00', leads: [0, 1], offset: 0, tz: 'Asia/Kolkata' };

// The date and time of day right now in a given time zone.
function localNow(tz, now) {
  let parts;
  try {
    parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
    }).formatToParts(now);
  } catch (e) {                       // unknown time zone name
    return localNow(DEFAULTS.tz, now);
  }
  const g = t => +parts.find(p => p.type === t).value;
  return { y: g('year'), m: g('month'), d: g('day'), minutes: g('hour') * 60 + g('minute') };
}

const rowToEvent = r => ({ id: r.id, name: r.name, type: r.type, d: r.h_day, m: r.h_month, y: r.h_year, notes: r.notes || '' });
const rowToSettings = r => r ? { time: r.remind_time, leads: r.leads || [], offset: r.offset_days || 0, tz: r.timezone || DEFAULTS.tz } : { ...DEFAULTS };

// Decide, for every user, which reminders are due right now. Pure function: easy to test.
function plan(users, now) {
  const out = [];
  for (const u of users) {
    const s = u.settings;
    const ln = localNow(s.tz, now);
    const [hh, mm] = s.time.split(':').map(Number);
    if (ln.minutes < hh * 60 + mm) continue;                 // not reminder time yet
    const today = H.date2jd(ln.y, ln.m, ln.d);
    const items = H.dueList(u.events, s, today);
    if (items.length) out.push({ userId: u.id, items });
  }
  return out;
}

async function sendTo(push, sub, payload) {
  try {
    await push.sendNotification(
      { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
      JSON.stringify(payload), { TTL: 24 * 3600, urgency: 'high' });
    return { ok: true };
  } catch (e) {
    return { ok: false, gone: e.statusCode === 404 || e.statusCode === 410, error: e };
  }
}

async function runCron({ supa, push, now = new Date() }) {
  const [subsR, setR, evR] = await Promise.all([
    supa.from('push_subscriptions').select('user_id,endpoint,p256dh,auth'),
    supa.from('user_settings').select('*'),
    supa.from('events').select('*')
  ]);
  for (const r of [subsR, setR, evR]) if (r.error) throw r.error;

  const subsBy = {}, setBy = {}, evBy = {};
  subsR.data.forEach(r => (subsBy[r.user_id] = subsBy[r.user_id] || []).push(r));
  setR.data.forEach(r => (setBy[r.user_id] = r));
  evR.data.forEach(r => (evBy[r.user_id] = evBy[r.user_id] || []).push(rowToEvent(r)));

  // Only people who have at least one phone registered for push.
  const users = Object.keys(subsBy).map(id => ({ id, settings: rowToSettings(setBy[id]), events: evBy[id] || [] }));
  let sent = 0, skipped = 0, removed = 0;

  for (const { userId, items } of plan(users, now)) {
    for (const d of items) {
      // The unique key makes sure each reminder goes out only once.
      const ins = await supa.from('notification_log')
        .upsert({ user_id: userId, event_id: d.ev.id, occurrence_jd: d.target, lead: d.lead },
                { onConflict: 'user_id,event_id,occurrence_jd,lead', ignoreDuplicates: true })
        .select();
      if (ins.error) throw ins.error;
      if (!ins.data || !ins.data.length) { skipped++; continue; }

      const t = H.notifText(d.ev, d.y, d.lead);
      const payload = { title: t.title, body: t.body, tag: d.key, data: { id: d.ev.id } };
      for (const sub of subsBy[userId]) {
        const r = await sendTo(push, sub, payload);
        if (r.ok) sent++;
        else if (r.gone) { await supa.from('push_subscriptions').delete().eq('endpoint', sub.endpoint); removed++; }
        else console.error('push failed', sub.endpoint.slice(0, 40), r.error && r.error.statusCode, r.error && r.error.body);
      }
    }
  }
  // Tidy up old log rows.
  await supa.from('notification_log').delete().lt('sent_at', new Date(now.getTime() - 60 * 864e5).toISOString());
  return { users: users.length, sent, skipped, removedSubscriptions: removed };
}

async function runTest({ supa, push, token }) {
  const { data, error } = await supa.auth.getUser(token);
  if (error || !data || !data.user) return { status: 401, body: { error: 'Not signed in' } };
  const { data: subs, error: e2 } = await supa.from('push_subscriptions').select('endpoint,p256dh,auth').eq('user_id', data.user.id);
  if (e2) throw e2;
  let sent = 0;
  for (const sub of subs) {
    const r = await sendTo(push, sub, { title: '🔔 Reminders are working', body: 'You will get alerts like this for birthdays and anniversaries.', tag: 'test' });
    if (r.ok) sent++;
    else if (r.gone) await supa.from('push_subscriptions').delete().eq('endpoint', sub.endpoint);
  }
  return { status: 200, body: { sent, devices: subs.length } };
}

module.exports = async (req, res) => {
  if (req.method !== 'POST') return res.status(405).json({ error: 'POST only' });
  const env = process.env;
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY || !env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY) {
    return res.status(500).json({ error: 'Server is missing environment variables' });
  }
  const { createClient } = require('@supabase/supabase-js');
  const push = require('web-push');
  push.setVapidDetails(env.VAPID_SUBJECT || 'mailto:admin@example.com', env.VAPID_PUBLIC_KEY, env.VAPID_PRIVATE_KEY);
  const supa = createClient(env.SUPABASE_URL, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } });

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const auth = req.headers.authorization || '';
    if (body.test && auth.startsWith('Bearer ')) {
      const r = await runTest({ supa, push, token: auth.slice(7) });
      return res.status(r.status).json(r.body);
    }
    if (!env.CRON_SECRET || req.headers['x-cron-secret'] !== env.CRON_SECRET) {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    return res.status(200).json(await runCron({ supa, push }));
  } catch (e) {
    console.error(e);
    return res.status(500).json({ error: 'Something went wrong' });
  }
};
module.exports.plan = plan;
module.exports.localNow = localNow;
module.exports.runCron = runCron;
