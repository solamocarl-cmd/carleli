// CARLELI service worker
// 1) Network-first caching: always loads the latest version, falls back to the cached copy offline.
// 2) Workout and meal reminders, written from the schedule the app saves in the 'carleli-reminders' cache:
//    • on-time reminders: the coach's server sends "lunch is due" at the exact minute (push), and
//      this worker writes the words (names and workouts never leave the phone)
//    • without them: periodic background sync on Android, or a nudge from the open app
const CACHE = 'carleli-v2.28';
const REM = 'carleli-reminders';
const ELI = 'carleli-eli';   // Eli's voice (7 MB): kept across app updates; a new voice gets a new file name
const ASSETS = ['./', './index.html', './manifest.webmanifest', './icon.svg', './icon-192.png', './icon-512.png', './icon-maskable-512.png', './apple-touch-icon.png'];
const LATER = ['./gcash-qr.jpg'];   // cached in the background so paying works offline; never blocks the install
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS).then(() => { LATER.forEach(u => c.add(u).catch(() => {})); })).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE && k !== REM && k !== ELI).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const req = e.request;
  const u = new URL(req.url);
  if (req.method !== 'GET' || u.origin !== location.origin || u.pathname.includes('/control/')) return;   // the coach's Control Center has its own worker
  if (/\/eli\/voice-\d+\.bin$/.test(u.pathname)) {   // cache first: downloaded once, then offline
    e.respondWith(caches.open(ELI).then(c => c.match(req).then(hit => hit || fetch(req).then(res => {
      if (res.status === 200) { const copy = res.clone(); c.keys().then(ks => Promise.all(ks.filter(k => k.url !== req.url).map(k => c.delete(k)))).then(() => c.put(req, copy)); }
      return res;
    }))));
    return;
  }
  e.respondWith(fetch(req).then(res => { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); return res; }).catch(() => caches.match(req).then(r => r || caches.match('./index.html'))));
});

const pad = n => String(n).padStart(2, '0');
const MEALS = { breakfast: 'Breakfast', lunch: 'Lunch', dinner: 'Dinner' };
const dayKey = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const readJson = async (c, f, d) => { try { const r = await c.match(f); return r ? await r.json() : d; } catch (e) { return d; } };
// the notification for one reminder, in the phone's own words
function note(cfg, id, key, snoozed, push) {
  const alarm = !!cfg.alarm, meal = MEALS[id] ? id : '';
  const o = { icon: 'icon-192.png', badge: 'icon-192.png', tag: 'carleli-' + key + (meal ? '-' + meal : ''), renotify: true, requireInteraction: alarm,
    vibrate: alarm ? [700, 300, 700, 300, 700, 300, 1000] : [200, 100, 200], data: { url: meal ? './#food' : './#week', meal, id } };
  if (push) o.actions = [{ action: 'snooze', title: 'Snooze 10 min' }, { action: 'go', title: meal ? `Log ${meal}` : 'Start workout' }];
  if (meal) return [`${MEALS[meal]} time`, { body: snoozed ? `Snoozed reminder: log your ${meal}.` : `${cfg.name ? cfg.name + ', log' : 'Log'} your ${meal} in a few seconds. Your usual foods are one tap away.`, ...o }];
  const day = cfg.days && cfg.days[key];
  return [day ? `Today: ${day.title}` : 'Workout reminder', { body: snoozed ? 'Snoozed reminder: time for your workout.' : day ? `${cfg.name ? cfg.name + ', ' : ''}${day.n} exercise${day.n === 1 ? '' : 's'} planned. Tap to start your workout.${cfg.nudge && Array.isArray(cfg.nudge.days) && cfg.nudge.days.includes(key) ? ' ' + String(cfg.nudge.text || '').slice(0, 120) : ''}` : 'Time for your workout.', ...o }];
}
function pruneSent(sent, now) { const old = dayKey(new Date(now - 7 * 864e5)); Object.keys(sent).forEach(k => { if (k.slice(0, 10) < old) delete sent[k]; }); }

async function remind() {
  const c = await caches.open(REM), res = await c.match('./reminders.json');
  if (!res) return;
  const cfg = await res.json();
  const now = new Date(), key = dayKey(now), mins = now.getHours() * 60 + now.getMinutes();
  const at = t => { const [h, m] = String(t || '07:00').split(':').map(Number); return (h || 0) * 60 + (m || 0); };
  const sent = await readJson(c, './reminded.json', {});
  const due = [];
  // workout day reminder (within 3 hours after its time)
  const day = cfg.on && cfg.days && cfg.days[key], wt = at(cfg.time);
  if (day && mins >= wt && mins < wt + 180 && !sent[key] && !sent[key + '|workout']) due.push(['workout', ...note(cfg, 'workout', key)]);
  // meal reminders (within 2 hours after their time), skipped when that meal is already logged
  for (const m of Object.keys(MEALS)) {
    const mc = cfg.meals && cfg.meals[m]; if (!mc || !mc.on) continue;
    const t = at(mc.time), logged = (cfg.logged && cfg.logged[key]) || [];
    if (mins >= t && mins < t + 120 && !logged.includes(m) && !sent[key + '|' + m]) due.push([m, ...note(cfg, m, key)]);
  }
  if (!due.length) return;
  due.forEach(([id]) => { sent[key + '|' + id] = 1; });
  pruneSent(sent, now);
  await c.put('./reminded.json', new Response(JSON.stringify(sent)));
  await Promise.all(due.map(([, title, o]) => self.registration.showNotification(title, o)));
}
self.addEventListener('periodicsync', e => { if (e.tag === 'carleli-daily') e.waitUntil(remind()); });
self.addEventListener('message', e => { if (e.data === 'carleli-check-reminder') e.waitUntil(remind()); });

// On-time reminder from the server: { items: [{ id: 'lunch', d: '2026-12-06', t: <due, seconds>, s: 1 if snoozed }], a }
async function onPush(msg) {
  const c = await caches.open(REM), now = Date.now();
  const cfg = await readJson(c, './reminders.json', {}), sent = await readJson(c, './reminded.json', {});
  const sub = await self.registration.pushManager.getSubscription().catch(() => null);
  const apple = !!(sub && /\.apple\.com\//.test(sub.endpoint));
  const items = ((msg && Array.isArray(msg.items)) ? msg.items : []).filter(it => {
    if (!it || !(MEALS[it.id] || it.id === 'workout') || !/^\d{4}-\d\d-\d\d$/.test(it.d)) return false;
    const k = it.d + '|' + it.id;
    if (it.s ? now - (sent[k + '|s'] || 0) < 5 * 60e3 : (sent[k] || (it.id === 'workout' && sent[it.d]))) return false;   // already shown on this phone
    if (MEALS[it.id] && ((cfg.logged && cfg.logged[it.d]) || []).includes(it.id)) return false;                       // logged in the meantime
    if (MEALS[it.id] && cfg.meals && cfg.meals[it.id] && cfg.meals[it.id].on === false && !it.s) return false;          // turned off here
    if (it.t && now / 1000 - it.t > (it.id === 'workout' ? 3 : 2) * 3600) return false;                                 // arrived too late
    return true;
  });
  items.forEach(it => { if (it.s) sent[it.d + '|' + it.id + '|s'] = now; else sent[it.d + '|' + it.id] = 1; });
  if (items.length) { pruneSent(sent, now); await c.put('./reminded.json', new Response(JSON.stringify(sent))); }
  const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const onScreen = wins.find(w => w.visibilityState === 'visible' && w.url.startsWith(self.registration.scope));
  if (items.length && onScreen) onScreen.postMessage({ type: 'carleli-alarm', items });   // CARLELI is open: full-screen alarm there
  if (!items.length || onScreen) {
    // iPhone requires every push to show a notification (or it stops delivering them): show a silent one and clear it
    if (apple) { await self.registration.showNotification('CARLELI', { tag: 'carleli-sync', silent: true, body: 'Reminders are up to date.' }); (await self.registration.getNotifications({ tag: 'carleli-sync' })).forEach(n => n.close()); }
    return;
  }
  await Promise.all(items.map(it => { const [title, o] = note({ ...cfg, alarm: msg.a === true || !!cfg.alarm }, it.id, it.d, !!it.s, true); return self.registration.showNotification(title, o); }));
}
self.addEventListener('push', e => { let msg = null; try { msg = e.data ? e.data.json() : null; } catch (x) {} e.waitUntil(onPush(msg)); });

// "Snooze 10 min" on a notification: the server rings again in 10 minutes (offline: the app does, once opened)
async function snooze(id) {
  const c = await caches.open(REM), p = await readJson(c, './push.json', null);
  try {
    const sub = await self.registration.pushManager.getSubscription();
    if (p && p.u && sub) {
      const r = await fetch(p.u.replace(/\/$/, '') + '/rest/v1/rpc/app_push_snooze', { method: 'POST', headers: { apikey: p.k, 'Content-Type': 'application/json' }, body: JSON.stringify({ p: { endpoint: sub.endpoint, id, min: 10 } }) });
      if (r.ok && (await r.json()).ok) return;
    }
  } catch (e) {}
  const s = await readJson(c, './snooze.json', {}); s[id] = Date.now() + 10 * 60e3;
  await c.put('./snooze.json', new Response(JSON.stringify(s)));
}
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const data = e.notification.data || {};
  if (e.action === 'snooze' && data.id) { e.waitUntil(snooze(data.id)); return; }
  const url = new URL(data.url || './', self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    const open = list.find(c => c.url.startsWith(self.registration.scope));
    const meal = data.meal;
    if (open) { open.postMessage(meal ? { type: 'carleli-open-meal', meal } : 'carleli-open-week'); return open.focus(); }
    return self.clients.openWindow(meal ? url.split('#')[0] + '#food' : url);
  }));
});
