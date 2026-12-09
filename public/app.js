(() => {
  'use strict';
  const H = HijriShared;
  const Cloud = window.Cloud || { enabled: false };
  const $ = (s, r = document) => r.querySelector(s);
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const uid = () => crypto.randomUUID ? crypto.randomUUID()
    : ([1e7] + -1e3 + -4e3 + -8e3 + -1e11).replace(/[018]/g, c => (c ^ crypto.getRandomValues(new Uint8Array(1))[0] & 15 >> c / 4).toString(16));
  const LEADS = [[0, 'On the day'], [1, '1 day before'], [3, '3 days before'], [7, '1 week before']];
  const st = { events: [], s: null, view: 'upcoming', cal: null, q: '', reg: null, installEvt: null,
    cloud: { user: null, offline: false }, pushOn: false, lastPull: 0, started: false };
  const dlg = $('#dlg');
  const icon = ev => (H.TYPES[ev.type] || H.TYPES.other).icon;

  /* ---------- boot ---------- */
  async function init() {
    st.s = await H.getSettings();
    st.events = await H.dbAll();
    bind();
    if ('serviceWorker' in navigator) {
      try { st.reg = await navigator.serviceWorker.register('sw.js'); } catch (e) { console.warn('SW failed', e); }
    }
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
    window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); st.installEvt = e; if (st.view === 'settings') render(); });
    if (Cloud.enabled && !(await startCloud())) return;   // login screen is showing
    start();
  }

  function start() {
    document.body.classList.remove('locked');
    const h = H.toH(H.todayJD(), st.s.offset);
    st.cal = { y: h.y, m: h.m };
    render();
    refreshPush();
    tick();
    if (!st.started) {
      st.started = true;
      setInterval(tick, 60000);
      document.addEventListener('visibilitychange', onVisible);
    }
  }

  async function onVisible() {
    if (document.hidden) return;
    renderHeader(); tick();
    if (Cloud.enabled && st.cloud.user && Date.now() - st.lastPull > 60000 && !dlg.open) { await pull(); render(); }
  }

  /* ---------- sign-in and sync (Supabase) ---------- */
  async function startCloud() {
    let user = null;
    try { user = await Cloud.getUser(); } catch (e) { console.warn(e); }
    if (!user) {
      const known = await H.kvGet('cloudUser');
      if (known && !navigator.onLine) {           // offline: show the saved copy
        st.cloud.offline = true;
        st.cloud.user = { id: known, email: await H.kvGet('cloudEmail') };
        return true;
      }
      showLogin();
      return false;
    }
    st.cloud.user = user;
    await H.kvSet('cloudUser', user.id);
    await H.kvSet('cloudEmail', user.email || '');
    await migrateLocal(user);
    await pull();
    return true;
  }

  // Reminders saved on this phone before sign-in are uploaded once.
  async function migrateLocal(user) {
    try {
      if (await H.kvGet('migrated:' + user.id)) return;
      const local = await H.dbAll();
      if (local.length) {
        const remote = await Cloud.pullAll();
        if (!remote.events.length) await Cloud.upsertEvents(local);
      }
      await H.kvSet('migrated:' + user.id, true);
    } catch (e) { console.warn('migrate failed', e); }
  }

  async function pull() {
    try {
      const { events, settings } = await Cloud.pullAll();
      await H.dbReplaceAll(events);
      st.events = events;
      const tz = (Intl.DateTimeFormat().resolvedOptions().timeZone) || st.s.tz;
      if (settings) {
        st.s = Object.assign(st.s, settings);
        if (settings.tz !== tz) { st.s.tz = tz; await Cloud.saveSettings(st.s); }   // keep the server on the phone's time zone
      } else {
        st.s.tz = tz; await Cloud.saveSettings(st.s);
      }
      await H.saveSettings(st.s);
      st.cloud.offline = false; st.lastPull = Date.now();
    } catch (e) { console.warn('sync failed', e); st.cloud.offline = true; }
  }

  const loginMsg = e => !navigator.onLine ? 'No internet connection. Please connect and try again.'
    : /invalid|credentials/i.test((e && e.message) || '') ? 'The email or password is not correct. Please try again.'
    : 'Could not sign in. Please try again.';

  function showLogin() {
    document.body.classList.add('locked');
    renderHeader();
    $('#view').innerHTML = `<div class="loginbox"><h1>Welcome</h1><p>Please sign in to see your reminders.</p>
      <form id="loginForm"><label>Email<input type="email" name="email" autocomplete="username" autocapitalize="none" required></label>
      <label>Password<input type="password" name="password" autocomplete="current-password" required></label>
      <label class="chk"><input type="checkbox" id="showpw"> Show password</label>
      <p id="loginErr" class="err" role="alert"></p>
      <button class="primary wide">Sign in</button></form></div>`;
    const f = $('#loginForm');
    $('#showpw').addEventListener('change', e => { f.password.type = e.target.checked ? 'text' : 'password'; });
    f.addEventListener('submit', async ev => {
      ev.preventDefault();
      const err = $('#loginErr'), btn = f.querySelector('button');
      err.textContent = ''; btn.disabled = true; btn.textContent = 'Signing in…';
      try { await Cloud.signIn(f.email.value, f.password.value); }
      catch (e) { err.textContent = loginMsg(e); btn.disabled = false; btn.textContent = 'Sign in'; return; }
      if (await startCloud()) start();
    });
  }

  async function refreshPush(verbose) {
    const ok = Cloud.enabled && st.cloud.user && Cloud.pushSupported() && 'Notification' in window && Notification.permission === 'granted';
    if (!ok) { st.pushOn = false; await H.kvSet('pushOn', false); return; }
    try {
      await Cloud.subscribePush(st.reg || await navigator.serviceWorker.ready);
      st.pushOn = true; await H.kvSet('pushOn', true);
    } catch (e) {
      console.warn('push setup failed', e);
      st.pushOn = false; await H.kvSet('pushOn', false);
      if (verbose) alert('Could not set up background reminders. Please check your internet connection and try again.');
    }
    if (st.view === 'settings') render();
  }

  const friendlyErr = () => navigator.onLine ? 'Could not save. Please try again.' : 'You are offline. Please connect to the internet and try again.';
  async function saveEvent(rec) {
    if (Cloud.enabled && st.cloud.user) { try { await Cloud.upsertEvent(rec); } catch (e) { console.warn(e); alert(friendlyErr()); return false; } }
    await H.dbPut(rec); st.events = await H.dbAll(); return true;
  }
  async function removeEvent(id) {
    if (Cloud.enabled && st.cloud.user) { try { await Cloud.deleteEvent(id); } catch (e) { console.warn(e); alert(friendlyErr()); return false; } }
    await H.dbDel(id); st.events = await H.dbAll(); return true;
  }

  async function tick() {
    if (!('Notification' in window) || Notification.permission !== 'granted' || !('serviceWorker' in navigator)) return;
    try { await H.checkAndNotify(st.reg || await navigator.serviceWorker.ready); } catch (e) { console.warn(e); }
  }

  /* ---------- render ---------- */
  function renderHeader() {
    const t = H.todayJD(), h = H.toH(t, st.s.offset);
    $('#hToday').textContent = H.hStr(h.d, h.m, h.y);
    $('#gToday').textContent = H.fmtG(t, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  }
  function render() {
    renderHeader();
    document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.view === st.view));
    $('#view').innerHTML = ({ upcoming: vUpcoming, calendar: vCalendar, all: vAll, settings: vSettings })[st.view]();
    $('#fab').hidden = st.view === 'settings';
  }

  const emptyState = () => `<div class="empty"><p>No reminders yet.<br>Add a birthday or anniversary by its Hijri date.</p><button class="primary" data-act="add">Add the first one</button></div>`;
  const when = n => n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : 'in ' + n + ' days';

  function occList() {
    const t = H.todayJD(), off = st.s.offset;
    return st.events.map(ev => { const o = H.nextOcc(ev, t, off); return { ev, jd: o.jd, y: o.y, d: o.d, days: o.jd - t }; })
      .sort((a, b) => a.jd - b.jd || a.ev.name.localeCompare(b.ev.name));
  }
  function card(o) {
    const yl = H.yearsLabel(o.ev, o.y);
    return `<button class="card" data-act="edit" data-id="${o.ev.id}"><span class="ico">${icon(o.ev)}</span>
      <span class="body"><b>${esc(o.ev.name)}</b>
      <small>${H.hStr(o.d, o.ev.m, o.y)} · ${H.fmtG(o.jd, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })}</small>
      ${yl ? `<small class="yl">${yl}</small>` : ''}</span>
      <span class="badge ${o.days <= 1 ? 'hot' : o.days <= 7 ? 'soon' : ''}">${when(o.days)}</span></button>`;
  }
  const offlineBanner = () => (Cloud.enabled && st.cloud.offline) ? '<div class="status warn">You are offline. Showing your saved reminders. Changes can’t be saved until you are back online.</div>' : '';
  function vUpcoming() {
    if (!st.events.length) return offlineBanner() + emptyState();
    const list = occList();
    const groups = [['This week', o => o.days <= 7], ['Next 30 days', o => o.days > 7 && o.days <= 30], ['Later', o => o.days > 30]];
    return offlineBanner() + groups.map(([title, fn]) => {
      const items = list.filter(fn);
      return items.length ? `<h2 class="sec">${title}</h2>${items.map(card).join('')}` : '';
    }).join('');
  }

  function vCalendar() {
    const { y, m } = st.cal, off = st.s.offset, len = H.monthLen(y, m);
    const first = H.fromH(y, m, 1, off), last = first + len - 1, today = H.todayJD();
    const wd = (first + 1) % 7; // 0 = Sunday
    const byDay = {};
    st.events.forEach(ev => { if (ev.m === m) (byDay[Math.min(ev.d, len)] = byDay[Math.min(ev.d, len)] || []).push(ev); });
    let cells = '';
    for (let i = 0; i < wd; i++) cells += '<span class="cell empty"></span>';
    for (let d = 1; d <= len; d++) {
      const jd = first + d - 1, gd = H.jd2date(jd).getUTCDate(), ev = byDay[d];
      cells += `<button class="cell ${jd === today ? 'today' : ''} ${ev ? 'has' : ''}" data-act="day" data-d="${d}">
        <b>${d}</b><i>${gd === 1 || d === 1 ? H.fmtG(jd, { day: 'numeric', month: 'short' }) : gd}</i>
        <span class="dots">${ev ? ev.slice(0, 3).map(icon).join('') : ''}</span></button>`;
    }
    const th = H.toH(today, off), here = th.y === y && th.m === m;
    return `<div class="calnav"><button data-act="prev" aria-label="Previous month">‹</button>
      <div class="t"><b>${H.MONTHS[m - 1]} ${y}</b><small>${H.fmtG(first, { day: 'numeric', month: 'short' })} – ${H.fmtG(last, { day: 'numeric', month: 'short', year: 'numeric' })}</small></div>
      <button data-act="next" aria-label="Next month">›</button></div>
      <div class="grid">${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(d => `<span class="dow">${d}</span>`).join('')}${cells}</div>
      ${here ? '' : '<button class="btn todaylink" data-act="todaycal">Back to this month</button>'}`;
  }

  function allList() {
    const q = st.q.trim().toLowerCase();
    const items = st.events.filter(e => !q || e.name.toLowerCase().includes(q))
      .sort((a, b) => a.m - b.m || a.d - b.d || a.name.localeCompare(b.name));
    if (!items.length) return `<div class="empty"><p>${st.events.length ? 'Nobody matches that name.' : 'Nothing saved yet.'}</p></div>`;
    let html = '', cur = 0;
    for (const e of items) {
      if (e.m !== cur) { cur = e.m; html += `<h2 class="sec">${H.MONTHS[cur - 1]}</h2>`; }
      html += `<button class="card" data-act="edit" data-id="${e.id}"><span class="ico">${icon(e)}</span>
        <span class="body"><b>${esc(e.name)}</b><small>${H.hStr(e.d, e.m, e.y)}${e.notes ? ' · ' + esc(e.notes) : ''}</small></span></button>`;
    }
    return html;
  }
  function vAll() {
    if (!st.events.length) return emptyState();
    return `<input class="search" id="q" type="search" placeholder="Search by name" value="${esc(st.q)}"><div id="allList">${allList()}</div>`;
  }

  function vSettings() {
    const s = st.s, perm = 'Notification' in window ? Notification.permission : 'unsupported';
    const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
    const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
    const cloudOn = Cloud.enabled && st.cloud.user;
    let status;
    if (perm === 'granted' && cloudOn) status = st.pushOn ? '<div class="status">Reminders are on. They will arrive on this phone even when the app is closed.</div>' : '<div class="status warn">Notifications are allowed, but reminders for when the app is closed are not set up on this phone yet. Tap “Turn on background reminders”.</div>';
    else if (perm === 'granted') status = '<div class="status">Notifications are on. They fire when you open the app, and in the background on Android when the browser allows it.</div>';
    else if (perm === 'denied') status = '<div class="status warn">Notifications are blocked. Allow them for this site in your browser settings.</div>';
    else if (perm === 'unsupported') status = '<div class="status warn">This browser can’t show notifications' + (ios && !standalone ? '. On iPhone, tap Share, then Add to Home Screen, and open the app from there.' : '.') + '</div>';
    else status = '<div class="status warn">Notifications are off.</div>';
    const t = H.todayJD(), h = H.toH(t, s.offset);
    return `${status}
    <div class="panel"><h3>Notifications</h3>
      <p>Choose when to be reminded.</p>
      <label>Time of day<input type="time" id="setTime" value="${esc(s.time)}"></label>
      ${LEADS.map(([n, l]) => `<label class="chk"><input type="checkbox" name="lead" value="${n}" ${s.leads.includes(n) ? 'checked' : ''}>${l}</label>`).join('')}
      <div class="row" style="margin-top:8px">
        ${perm !== 'granted' && perm !== 'unsupported' ? '<button class="primary" data-act="notif">Turn on notifications</button>' : ''}
        ${perm === 'granted' && cloudOn && !st.pushOn ? '<button class="primary" data-act="notif">Turn on background reminders</button>' : ''}
        ${perm === 'granted' ? '<button class="btn" data-act="testnotif">Send a test</button>' : ''}
      </div></div>
    <div class="panel"><h3>Reliable reminders in your phone calendar</h3>
      <p>Download all reminders for the next 10 years as a calendar file. Open it to add them to your phone’s calendar, which will alert you even when this app is closed. Do this again after you add people.</p>
      <button class="btn" data-act="ics">Export calendar file (.ics)</button></div>
    <div class="panel"><h3>Date adjustment</h3>
      <p>Today shows as <b>${H.hStr(h.d, h.m, h.y)}</b>. If your Bohra calendar shows a different date, adjust it here.</p>
      <select id="setOff">${[[-1, 'My calendar is 1 day behind'], [0, 'Matches my calendar'], [1, 'My calendar is 1 day ahead']].map(([v, l]) => `<option value="${v}" ${s.offset === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
    <div class="panel"><h3>Backup</h3>
      <p>${cloudOn ? 'Your reminders are saved online. You can also keep a backup file.' : 'Your reminders are stored only on this device. Save a backup file in case you clear browser data or change phones.'}</p>
      <div class="row"><button class="btn" data-act="backup">Save backup</button><button class="btn" data-act="restore">Restore backup</button>
      ${st.installEvt ? '<button class="btn" data-act="install">Install app</button>' : ''}</div></div>
    ${cloudOn ? `<div class="panel"><h3>Account</h3><p>Signed in as <b>${esc(st.cloud.user.email || '')}</b>. Your reminders are saved online, so they are the same on every phone you sign in on.</p><button class="btn" data-act="signout">Sign out</button></div>` : ''}`;
  }

  /* ---------- add / edit ---------- */
  function openForm(init = {}) {
    const e = Object.assign({ type: 'birthday', d: 1, m: st.cal ? st.cal.m : 1, y: '', name: '', notes: '' }, init), isNew = !e.id;
    const days = Array.from({ length: 30 }, (_, i) => `<option ${e.d === i + 1 ? 'selected' : ''}>${i + 1}</option>`).join('');
    const months = H.MONTHS.map((n, i) => `<option value="${i + 1}" ${e.m === i + 1 ? 'selected' : ''}>${n}</option>`).join('');
    dlg.innerHTML = `<form id="f" autocomplete="off"><h2>${isNew ? 'Add a reminder' : 'Edit reminder'}</h2>
      <label>Name<input name="name" required maxlength="60" value="${esc(e.name)}" placeholder="e.g. Fatema Behen"></label>
      <div class="seg">${Object.entries(H.TYPES).map(([k, t]) => `<label><input type="radio" name="type" value="${k}" ${e.type === k ? 'checked' : ''}><span>${t.icon} ${t.label}</span></label>`).join('')}</div>
      <div class="row3"><label>Day<select name="d">${days}</select></label>
        <label>Hijri month<select name="m">${months}</select></label>
        <label>Year<input name="y" type="number" inputmode="numeric" min="1" max="1700" value="${e.y || ''}" placeholder="1420"></label></div>
      <label>Only know the English date? Pick it here<input type="date" name="g"></label>
      <p class="hint" id="pv"></p>
      <label>Notes (optional)<textarea name="notes" rows="2" maxlength="200">${esc(e.notes)}</textarea></label>
      <div class="actions">${isNew ? '' : '<button type="button" class="danger" data-f="del">Delete</button>'}<span></span>
        <button type="button" data-f="cancel">Cancel</button><button class="primary">Save</button></div></form>`;
    const f = $('#f');
    const preview = () => {
      const d = +f.d.value, m = +f.m.value, o = H.nextOcc({ d, m }, H.todayJD(), st.s.offset);
      let t = 'Next: ' + H.fmtG(o.jd, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) + ' (' + when(o.jd - H.todayJD()) + ')';
      if (d === 30 && m === 12) t += '. Zilhaj has 30 days only in leap years; other years use the 29th.';
      else if (d === 30 && m % 2 === 0) t += '. This month has 29 days, so the 29th is used.';
      $('#pv').textContent = t;
    };
    f.addEventListener('input', ev => {
      if (ev.target.name === 'g' && ev.target.value) {
        const [yy, mm, dd] = ev.target.value.split('-').map(Number), h = H.toH(H.date2jd(yy, mm, dd), st.s.offset);
        f.d.value = h.d; f.m.value = h.m; f.y.value = h.y;
      }
      preview();
    });
    f.addEventListener('submit', async ev => {
      ev.preventDefault();
      const fd = new FormData(f), name = String(fd.get('name')).trim();
      if (!name) return;
      const rec = { id: e.id || uid(), name, type: fd.get('type'), d: +fd.get('d'), m: +fd.get('m'), y: fd.get('y') ? +fd.get('y') : null, notes: String(fd.get('notes')).trim() };
      if (!(await saveEvent(rec))) return;
      dlg.close(); render(); tick();
    });
    f.addEventListener('click', async ev => {
      const a = ev.target.dataset.f;
      if (a === 'cancel') dlg.close();
      if (a === 'del' && confirm('Delete ' + e.name + '?')) { if (await removeEvent(e.id)) { dlg.close(); render(); } }
    });
    preview();
    dlg.showModal();
  }

  function openDay(d) {
    const { y, m } = st.cal, len = H.monthLen(y, m), jd = H.fromH(y, m, d, st.s.offset);
    const evs = st.events.filter(e => e.m === m && Math.min(e.d, len) === d);
    dlg.innerHTML = `<h2>${H.hStr(d, m, y)}</h2><p class="hint" style="color:var(--muted)">${H.fmtG(jd, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</p>
      <div class="sheetlist">${evs.map(e => `<button class="card" data-act="edit" data-id="${e.id}"><span class="ico">${icon(e)}</span><span class="body"><b>${esc(e.name)}</b><small>${H.yearsLabel(e, y) || H.TYPES[e.type].label}</small></span></button>`).join('') || '<p style="color:var(--muted)">Nothing on this day.</p>'}</div>
      <div class="actions"><span></span><button type="button" data-f="cancel">Close</button><button class="primary" data-f="add" data-d="${d}">Add here</button></div>`;
    dlg.showModal();
  }

  /* ---------- actions ---------- */
  async function saveFile(name, mime, text) {
    const file = new File([text], name, { type: mime });
    if (/Android|iPhone|iPad/.test(navigator.userAgent) && navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: name }); return; } catch (e) { if (e.name === 'AbortError') return; }
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(file); a.download = name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }
  async function enableNotifications() {
    if (!('Notification' in window)) return render();
    const p = await Notification.requestPermission();
    if (p === 'granted') {
      const reg = st.reg || await navigator.serviceWorker.ready;
      if ('periodicSync' in reg) { try { await reg.periodicSync.register('hijri-check', { minInterval: 12 * 3600 * 1000 }); } catch (e) { /* not allowed, fine */ } }
      await refreshPush(true);
      tick();
    }
    render();
  }
  async function saveSettingsAndRefresh(rerender) {
    await H.saveSettings(st.s);
    if (Cloud.enabled && st.cloud.user) { try { await Cloud.saveSettings(st.s); } catch (e) { console.warn('settings sync failed', e); } }
    if (rerender) render();
  }

  const actions = {
    add: () => openForm(),
    edit: id => { dlg.close(); openForm(st.events.find(e => e.id === id)); },
    day: d => openDay(+d),
    prev: () => { st.cal = st.cal.m === 1 ? { y: st.cal.y - 1, m: 12 } : { y: st.cal.y, m: st.cal.m - 1 }; render(); },
    next: () => { st.cal = st.cal.m === 12 ? { y: st.cal.y + 1, m: 1 } : { y: st.cal.y, m: st.cal.m + 1 }; render(); },
    todaycal: () => { const h = H.toH(H.todayJD(), st.s.offset); st.cal = { y: h.y, m: h.m }; render(); },
    notif: enableNotifications,
    testnotif: async () => {
      if (Cloud.enabled && st.cloud.user && st.pushOn) {
        try { const r = await Cloud.sendTestPush(); if (r && r.sent > 0) return alert('A test reminder was sent. It should appear in a few seconds.'); } catch (e) { console.warn(e); }
      }
      const reg = st.reg || await navigator.serviceWorker.ready;
      reg.showNotification('🔔 Reminders are working', { body: 'You will see alerts like this for birthdays and anniversaries.', icon: 'icons/icon-192.png', tag: 'test' });
    },
    ics: () => saveFile('hijri-reminders.ics', 'text/calendar', H.buildICS(st.events, st.s, 10)),
    backup: () => saveFile('hijri-reminders-backup.json', 'application/json', JSON.stringify({ app: 'hijri-reminders', v: 1, settings: st.s, events: st.events }, null, 2)),
    restore: () => $('#restoreFile').click(),
    signout: async () => {
      if (!confirm('Sign out on this phone?')) return;
      try { await Cloud.signOut(st.reg || await navigator.serviceWorker.ready); } catch (e) { console.warn(e); }
      await H.dbClear(); await H.kvDel('cloudUser'); await H.kvDel('cloudEmail'); await H.kvSet('pushOn', false);
      st.events = []; st.cloud.user = null; st.pushOn = false; st.view = 'upcoming';
      showLogin();
    },
    install: async () => { if (st.installEvt) { st.installEvt.prompt(); st.installEvt = null; render(); } }
  };

  function bind() {
    $('#tabs').addEventListener('click', e => { const b = e.target.closest('button'); if (b) { st.view = b.dataset.view; render(); } });
    $('#fab').addEventListener('click', () => openForm());
    $('#view').addEventListener('click', e => { const b = e.target.closest('[data-act]'); if (b && actions[b.dataset.act]) actions[b.dataset.act](b.dataset.id || b.dataset.d); });
    $('#view').addEventListener('input', e => {
      if (e.target.id === 'q') { st.q = e.target.value; $('#allList').innerHTML = allList(); }
    });
    $('#view').addEventListener('change', async e => {
      if (e.target.id === 'setTime' && e.target.value) { st.s.time = e.target.value; await saveSettingsAndRefresh(); }
      if (e.target.name === 'lead') { st.s.leads = [...document.querySelectorAll('input[name=lead]:checked')].map(i => +i.value).sort((a, b) => a - b); await saveSettingsAndRefresh(); }
      if (e.target.id === 'setOff') { st.s.offset = +e.target.value; const h = H.toH(H.todayJD(), st.s.offset); st.cal = { y: h.y, m: h.m }; await saveSettingsAndRefresh(true); }
    });
    // clicks inside the dialog sheet (day list)
    dlg.addEventListener('click', e => {
      if (e.target === dlg) return dlg.close();
      const b = e.target.closest('[data-act="edit"]'); if (b) return actions.edit(b.dataset.id);
      const f = e.target.dataset.f;
      if (f === 'cancel' && !$('#f')) dlg.close();
      if (f === 'add') { const d = +e.target.dataset.d; dlg.close(); openForm({ d, m: st.cal.m }); }
    });
    $('#restoreFile').addEventListener('change', async e => {
      const file = e.target.files[0]; if (!file) return;
      try {
        const data = JSON.parse(await file.text());
        if (data.app !== 'hijri-reminders' || !Array.isArray(data.events)) throw new Error('bad file');
        const valid = data.events.filter(ev => ev.id && ev.name && ev.d && ev.m);
        if (Cloud.enabled && st.cloud.user) await Cloud.upsertEvents(valid);
        for (const ev of valid) await H.dbPut(ev);
        if (data.settings) { st.s = Object.assign(st.s, data.settings); await saveSettingsAndRefresh(); }
        st.events = await H.dbAll(); render(); alert('Restored ' + data.events.length + ' reminders.');
      } catch (err) { alert('That file isn’t a Hijri Reminders backup.'); }
      e.target.value = '';
    });
  }

  init();
})();
