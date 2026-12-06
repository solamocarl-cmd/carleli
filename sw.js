// CARLELI service worker
// 1) Network-first caching: always loads the latest version, falls back to the cached copy offline.
// 2) Workout and meal reminders: shows what's due from the schedule the app saves in the
//    'carleli-reminders' cache (periodic background sync on Android, or a nudge from the open app).
const CACHE = 'carleli-v2.18';
const REM = 'carleli-reminders';
const ASSETS = ['./', './index.html', './manifest.webmanifest', './icon.svg', './icon-192.png', './icon-512.png', './icon-maskable-512.png', './apple-touch-icon.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(ASSETS)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE && k !== REM).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const req = e.request;
  const u = new URL(req.url);
  if (req.method !== 'GET' || u.origin !== location.origin || u.pathname.includes('/control/')) return;   // the coach's Control Center has its own worker
  e.respondWith(fetch(req).then(res => { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); return res; }).catch(() => caches.match(req).then(r => r || caches.match('./index.html'))));
});

const pad = n => String(n).padStart(2, '0');
const MEALS = { breakfast: 'Breakfast', lunch: 'Lunch', dinner: 'Dinner' };
async function remind() {
  const c = await caches.open(REM), res = await c.match('./reminders.json');
  if (!res) return;
  const cfg = await res.json();
  const now = new Date(), key = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`, mins = now.getHours() * 60 + now.getMinutes();
  const at = t => { const [h, m] = String(t || '07:00').split(':').map(Number); return (h || 0) * 60 + (m || 0); };
  const sentRes = await c.match('./reminded.json'), sent = sentRes ? await sentRes.json() : {};
  const alarm = !!cfg.alarm, opts = (tag, url, meal) => ({ icon: 'icon-192.png', badge: 'icon-192.png', tag, renotify: true, requireInteraction: alarm, vibrate: alarm ? [700, 300, 700, 300, 700, 300, 1000] : [200, 100, 200], data: { url, meal } });
  const due = [];
  // workout day reminder (within 3 hours after its time)
  const day = cfg.on && cfg.days && cfg.days[key], wt = at(cfg.time);
  if (day && mins >= wt && mins < wt + 180 && !sent[key] && !sent[key + '|workout'])
    due.push(['workout', `Today: ${day.title}`, { body: `${cfg.name ? cfg.name + ', ' : ''}${day.n} exercise${day.n === 1 ? '' : 's'} planned. Tap to start your workout.`, ...opts('carleli-' + key, './#week', '') }]);
  // meal reminders (within 2 hours after their time), skipped when that meal is already logged
  for (const m of Object.keys(MEALS)) {
    const mc = cfg.meals && cfg.meals[m]; if (!mc || !mc.on) continue;
    const t = at(mc.time), logged = (cfg.logged && cfg.logged[key]) || [];
    if (mins >= t && mins < t + 120 && !logged.includes(m) && !sent[key + '|' + m])
      due.push([m, `${MEALS[m]} time`, { body: `${cfg.name ? cfg.name + ', log' : 'Log'} your ${m} in a few seconds. Your usual foods are one tap away.`, ...opts('carleli-' + key + '-' + m, './#food', m) }]);
  }
  if (!due.length) return;
  due.forEach(([id]) => { sent[key + '|' + id] = 1; });
  Object.keys(sent).forEach(k => { if (k.slice(0, 10) < new Date(now - 7 * 864e5).toISOString().slice(0, 10)) delete sent[k]; });
  await c.put('./reminded.json', new Response(JSON.stringify(sent)));
  await Promise.all(due.map(([, title, o]) => self.registration.showNotification(title, o)));
}
self.addEventListener('periodicsync', e => { if (e.tag === 'carleli-daily') e.waitUntil(remind()); });
self.addEventListener('message', e => { if (e.data === 'carleli-check-reminder') e.waitUntil(remind()); });
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || './', self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    const open = list.find(c => c.url.startsWith(self.registration.scope));
    const meal = e.notification.data && e.notification.data.meal;
    if (open) { open.postMessage(meal ? { type: 'carleli-open-meal', meal } : 'carleli-open-week'); return open.focus(); }
    return self.clients.openWindow(meal ? url.split('#')[0] + '#food' : url);
  }));
});
