/* Shared by the page (index.html) and the service worker (sw.js). */
(function (root) {
  'use strict';

  const MONTHS = ['Moharram', 'Safar', 'Rabi-ul-Awwal', 'Rabi-ul-Aakhar', 'Jumadil-Ula', 'Jumadil-Ukhra',
    'Rajab', 'Shaban', 'Ramadan', 'Shawwal', 'Zilqad', 'Zilhaj'];
  const TYPES = {
    birthday: { icon: '🎂', label: 'Birthday' },
    anniversary: { icon: '💍', label: 'Anniversary' },
    other: { icon: '⭐', label: 'Other' }
  };

  /* ---------- Fatimi / Misri (Bohra) tabular Hijri calendar ----------
     Odd months 30 days, even months 29, Zilhaj gets 30 in leap years.
     Leap years in the 30-year cycle: 2,5,8,10,13,16,19,21,24,27,29 (Fatimi scheme),
     with the Thursday ("astronomical") epoch: 1 Moharram 1 AH = 15 July 622 (JD 1948439).
     "offset" = days your Bohra calendar is AHEAD of this calculation (-1, 0, +1), for rare differences. */
  const EPOCH = 1948439;
  const LEAPS = [2, 5, 8, 10, 13, 16, 19, 21, 24, 27, 29];
  const isLeap = y => LEAPS.includes(y % 30);
  const monthLen = (y, m) => (m % 2 === 1 || (m === 12 && isLeap(y))) ? 30 : 29;
  const leapsBefore = y => { const n = y - 1; return Math.floor(n / 30) * 11 + LEAPS.filter(r => r <= n % 30).length; };
  const yearStart = y => EPOCH + 354 * (y - 1) + leapsBefore(y);
  const monthOff = m => Math.ceil(29.5 * (m - 1));
  const h2jd = (y, m, d) => yearStart(y) + monthOff(m) + d - 1;
  function jd2h(jd) {
    let y = Math.floor((jd - EPOCH) * 30 / 10631) + 1;
    while (yearStart(y + 1) <= jd) y++;
    while (yearStart(y) > jd) y--;
    const doy = jd - yearStart(y);
    let m = 12;
    while (monthOff(m) > doy) m--;
    return { y, m, d: doy - monthOff(m) + 1 };
  }
  const toH = (jd, off) => jd2h(jd + (off || 0));
  const fromH = (y, m, d, off) => h2jd(y, m, d) - (off || 0);

  /* ---------- Gregorian helpers (day numbers, timezone-safe) ---------- */
  const date2jd = (y, m, d) => Math.floor(Date.UTC(y, m - 1, d) / 864e5) + 2440588;
  const jd2date = jd => new Date((jd - 2440588) * 864e5); // UTC midnight
  const todayJD = () => { const n = new Date(); return date2jd(n.getFullYear(), n.getMonth() + 1, n.getDate()); };
  const fmtG = (jd, opts) => jd2date(jd).toLocaleDateString('en-GB', Object.assign({ timeZone: 'UTC' }, opts));

  /* ---------- Reminder maths ---------- */
  const occ = (ev, y, off) => fromH(y, ev.m, Math.min(ev.d, monthLen(y, ev.m)), off);
  function nextOcc(ev, fromJD, off) {
    const hy = toH(fromJD, off).y;
    for (let y = hy; y <= hy + 2; y++) {
      const jd = occ(ev, y, off);
      if (jd >= fromJD) return { jd, y, d: Math.min(ev.d, monthLen(y, ev.m)) };
    }
  }
  const ord = n => { const v = n % 100, s = ['th', 'st', 'nd', 'rd']; return n + (s[(v - 20) % 10] || s[v] || s[0]); };
  const hStr = (d, m, y) => d + ' ' + MONTHS[m - 1] + (y ? ' ' + y : '');
  function yearsLabel(ev, y) {
    if (!ev.y) return '';
    const n = y - ev.y;
    if (n <= 0) return '';
    return ev.type === 'birthday' ? 'turns ' + n : ev.type === 'anniversary' ? ord(n) + ' anniversary' : n + ' years';
  }

  /* ---------- Storage (IndexedDB, readable from the service worker) ---------- */
  let _db;
  function openDB() {
    return _db || (_db = new Promise((res, rej) => {
      const r = indexedDB.open('hijri-reminders', 1);
      r.onupgradeneeded = () => { r.result.createObjectStore('events', { keyPath: 'id' }); r.result.createObjectStore('kv'); };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    }));
  }
  async function tx(store, mode, fn) {
    const db = await openDB();
    return new Promise((res, rej) => {
      const t = db.transaction(store, mode);
      const rq = fn(t.objectStore(store));
      t.oncomplete = () => res(rq && rq.result);
      t.onerror = () => rej(t.error);
    });
  }
  const dbAll = () => tx('events', 'readonly', s => s.getAll());
  const dbPut = ev => tx('events', 'readwrite', s => s.put(ev));
  const dbDel = id => tx('events', 'readwrite', s => s.delete(id));
  const dbClear = () => tx('events', 'readwrite', s => s.clear());
  function dbReplaceAll(list) {
    return openDB().then(db => new Promise((res, rej) => {
      const t = db.transaction('events', 'readwrite');
      const st = t.objectStore('events');
      st.clear();
      list.forEach(e => st.put(e));
      t.oncomplete = () => res();
      t.onerror = () => rej(t.error);
    }));
  }
  const kvDel = k => tx('kv', 'readwrite', s => s.delete(k));
  const kvGet = k => tx('kv', 'readonly', s => s.get(k));
  const kvSet = (k, v) => tx('kv', 'readwrite', s => s.put(v, k));
  async function getSettings() {
    let tz = 'Asia/Kolkata';
    try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || tz; } catch (e) { /* keep default */ }
    return Object.assign({ time: '09:00', leads: [0, 1], offset: 0, tz }, (await kvGet('settings')) || {});
  }
  const saveSettings = s => kvSet('settings', s);

  /* ---------- Notifications ---------- */
  // Which reminders fall due today? Used by the phone AND the server so both agree.
  function dueList(events, s, today) {
    const out = [];
    for (const ev of events) {
      for (const lead of s.leads) {
        const target = today + lead;
        const y = toH(target, s.offset).y;
        if (occ(ev, y, s.offset) !== target) continue;
        out.push({ ev, lead, target, y, key: ev.id + ':' + target + ':' + lead });
      }
    }
    return out;
  }
  function notifText(ev, y, lead) {
    const T = TYPES[ev.type] || TYPES.other;
    const when = lead === 0 ? 'Today' : lead === 1 ? 'Tomorrow' : 'In ' + lead + ' days';
    const yl = yearsLabel(ev, y);
    return {
      title: T.icon + ' ' + ev.name,
      body: when + ' · ' + T.label + ' · ' + hStr(Math.min(ev.d, monthLen(y, ev.m)), ev.m, y) + (yl ? ' (' + yl + ')' : '')
    };
  }
  async function checkAndNotify(reg) {
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return 0;
    if (await kvGet('pushOn')) return 0;                 // the server sends these instead
    const s = await getSettings();
    const events = await dbAll();
    const now = new Date();
    const [hh, mm] = s.time.split(':').map(Number);
    if (now.getHours() * 60 + now.getMinutes() < hh * 60 + mm) return 0; // not time yet
    const today = todayJD();
    const fired = (await kvGet('fired')) || {};
    let n = 0;
    for (const d of dueList(events, s, today)) {
      if (fired[d.key]) continue;
      fired[d.key] = today;
      const t = notifText(d.ev, d.y, d.lead);
      await reg.showNotification(t.title, {
        body: t.body, tag: d.key, icon: 'icons/icon-192.png', badge: 'icons/icon-192.png', data: { id: d.ev.id }
      });
      n++;
    }
    for (const k in fired) if (fired[k] < today - 30) delete fired[k];
    await kvSet('fired', fired);
    return n;
  }

  /* ---------- .ics export (phone calendar alarms are the most reliable reminder) ---------- */
  const icsEsc = t => String(t || '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
  const ymd = jd => { const d = jd2date(jd); return d.getUTCFullYear() + String(d.getUTCMonth() + 1).padStart(2, '0') + String(d.getUTCDate()).padStart(2, '0'); };
  function buildICS(events, s, years) {
    const today = todayJD();
    const hy = toH(today, s.offset).y;
    const [hh, mm] = s.time.split(':').map(Number);
    const timeMin = hh * 60 + mm;
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
    const L = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Hijri Reminders//EN', 'CALSCALE:GREGORIAN', 'X-WR-CALNAME:Hijri Reminders'];
    for (const ev of events) {
      const T = TYPES[ev.type] || TYPES.other;
      for (let y = hy; y <= hy + (years || 10); y++) {
        const jd = occ(ev, y, s.offset);
        if (jd < today) continue;
        const yl = yearsLabel(ev, y);
        L.push('BEGIN:VEVENT', 'UID:' + ev.id + '-' + y + '@hijri-reminders', 'DTSTAMP:' + stamp,
          'DTSTART;VALUE=DATE:' + ymd(jd), 'DTEND;VALUE=DATE:' + ymd(jd + 1),
          'SUMMARY:' + icsEsc(T.icon + ' ' + ev.name + ' – ' + T.label + (yl ? ' (' + yl + ')' : '')),
          'DESCRIPTION:' + icsEsc(hStr(Math.min(ev.d, monthLen(y, ev.m)), ev.m, y) + (ev.notes ? '\n' + ev.notes : '')),
          'TRANSP:TRANSPARENT');
        for (const lead of s.leads) {
          const before = lead * 1440 - timeMin; // minutes before midnight of the event day
          L.push('BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:' + icsEsc(ev.name),
            'TRIGGER:' + (before > 0 ? '-PT' + before + 'M' : 'PT' + (-before) + 'M'), 'END:VALARM');
        }
        L.push('END:VEVENT');
      }
    }
    L.push('END:VCALENDAR');
    return L.join('\r\n');
  }

  const api = { MONTHS, TYPES, isLeap, monthLen, h2jd, jd2h, toH, fromH, date2jd, jd2date, todayJD, fmtG,
    occ, nextOcc, ord, hStr, yearsLabel, dbAll, dbPut, dbDel, dbClear, dbReplaceAll, kvGet, kvSet, kvDel,
    getSettings, saveSettings, dueList, notifText, checkAndNotify, buildICS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.HijriShared = api;
})(typeof self !== 'undefined' ? self : globalThis);
