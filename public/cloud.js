/* Supabase layer: sign-in, sync and push subscriptions.
   If config.js is not filled in, Cloud.enabled is false and the app runs
   exactly as before, storing everything on the device only. */
(function (root) {
  'use strict';
  const cfg = root.HIJRI_CONFIG || {};
  const configured = !!(cfg.SUPABASE_URL && cfg.SUPABASE_ANON_KEY &&
    cfg.SUPABASE_URL.indexOf('YOUR-') === -1 && cfg.SUPABASE_ANON_KEY.indexOf('YOUR-') === -1);
  const lib = root.supabase;
  const enabled = !!(configured && lib && lib.createClient);
  const client = enabled
    ? lib.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
        auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false }
      })
    : null;

  const fromRow = r => ({ id: r.id, name: r.name, type: r.type, d: r.h_day, m: r.h_month, y: r.h_year, notes: r.notes || '' });
  const toRow = (ev, userId) => ({
    id: ev.id, user_id: userId, name: ev.name, type: ev.type,
    h_day: ev.d, h_month: ev.m, h_year: ev.y || null, notes: ev.notes || ''
  });
  const fail = r => { if (r && r.error) throw r.error; return r; };

  async function session() {
    const { data } = await client.auth.getSession();
    return data && data.session ? data.session : null;
  }
  async function getUser() { const s = await session(); return s ? s.user : null; }
  async function uid() { const u = await getUser(); if (!u) throw new Error('Not signed in'); return u.id; }

  async function signIn(email, password) {
    const r = await client.auth.signInWithPassword({ email: email.trim(), password });
    if (r.error) throw r.error;
    return r.data.user;
  }

  async function pullAll() {
    const [e, s] = await Promise.all([
      client.from('events').select('*').order('created_at', { ascending: true }),
      client.from('user_settings').select('*').maybeSingle()
    ]);
    fail(e); fail(s);
    return {
      events: (e.data || []).map(fromRow),
      settings: s.data ? { time: s.data.remind_time, leads: s.data.leads, offset: s.data.offset_days, tz: s.data.timezone } : null
    };
  }
  async function upsertEvent(ev) { fail(await client.from('events').upsert(toRow(ev, await uid()))); }
  async function upsertEvents(list) {
    const id = await uid();
    for (let i = 0; i < list.length; i += 200) {
      fail(await client.from('events').upsert(list.slice(i, i + 200).map(ev => toRow(ev, id))));
    }
  }
  async function deleteEvent(id) { fail(await client.from('events').delete().eq('id', id)); }
  async function saveSettings(s) {
    fail(await client.from('user_settings').upsert({
      user_id: await uid(), remind_time: s.time, leads: s.leads, offset_days: s.offset, timezone: s.tz
    }));
  }

  /* ---------- Push ---------- */
  function b64ToBytes(b64) {
    const pad = '='.repeat((4 - b64.length % 4) % 4);
    const raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
    return Uint8Array.from(raw, c => c.charCodeAt(0));
  }
  const pushSupported = () => !!(root.PushManager && root.Notification && 'serviceWorker' in navigator && cfg.VAPID_PUBLIC_KEY && cfg.VAPID_PUBLIC_KEY.indexOf('YOUR-') === -1);

  async function subscribePush(reg) {
    if (!pushSupported()) throw new Error('Push is not supported here');
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(cfg.VAPID_PUBLIC_KEY) });
    const j = sub.toJSON();
    fail(await client.from('push_subscriptions').upsert({
      user_id: await uid(), endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth,
      user_agent: (navigator.userAgent || '').slice(0, 200)
    }, { onConflict: 'endpoint' }));
    return true;
  }
  async function unsubscribePush(reg) {
    try {
      const sub = reg && await reg.pushManager.getSubscription();
      if (sub) {
        await client.from('push_subscriptions').delete().eq('endpoint', sub.endpoint);
        await sub.unsubscribe();
      }
    } catch (e) { /* best effort */ }
  }
  async function sendTestPush() {
    const s = await session();
    if (!s) throw new Error('Not signed in');
    const res = await fetch('/api/send-reminders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + s.access_token },
      body: JSON.stringify({ test: true })
    });
    if (!res.ok) throw new Error('Test failed (' + res.status + ')');
    return res.json();
  }

  async function signOut(reg) {
    await unsubscribePush(reg);
    await client.auth.signOut();
  }

  root.Cloud = { enabled, pushSupported, session, getUser, signIn, signOut, pullAll,
    upsertEvent, upsertEvents, deleteEvent, saveSettings, subscribePush, unsubscribePush, sendTestPush };
})(typeof self !== 'undefined' ? self : globalThis);
