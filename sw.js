// CARLELI service worker
// 1) Network-first caching: always loads the latest version, falls back to the cached copy offline.
// 2) Workout reminders: shows today's reminder from the schedule the app saves in the
//    'carleli-reminders' cache (periodic background sync on Android, or a nudge from the open app).
const CACHE = 'carleli-v2.15';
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
async function remind() {
  const c = await caches.open(REM), res = await c.match('./reminders.json');
  if (!res) return;
  const cfg = await res.json();
  if (!cfg.on || !cfg.days) return;
  const now = new Date(), key = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`, day = cfg.days[key];
  if (!day) return;
  const [h, m] = String(cfg.time || '07:00').split(':').map(Number);
  if (now.getHours() * 60 + now.getMinutes() < h * 60 + m) return;
  const sentRes = await c.match('./reminded.json'), sent = sentRes ? await sentRes.json() : {};
  if (sent[key]) return;
  sent[key] = 1;
  await c.put('./reminded.json', new Response(JSON.stringify(sent)));
  await self.registration.showNotification(`Today: ${day.title}`, {
    body: `${cfg.name ? cfg.name + ', ' : ''}${day.n} exercise${day.n === 1 ? '' : 's'} planned. Tap to start your workout.`,
    icon: 'icon-192.png', badge: 'icon-192.png', tag: 'carleli-' + key, data: { url: './#week' },
  });
}
self.addEventListener('periodicsync', e => { if (e.tag === 'carleli-daily') e.waitUntil(remind()); });
self.addEventListener('message', e => { if (e.data === 'carleli-check-reminder') e.waitUntil(remind()); });
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || './', self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    const open = list.find(c => c.url.startsWith(self.registration.scope));
    if (open) { open.postMessage('carleli-open-week'); return open.focus(); }
    return self.clients.openWindow(url);
  }));
});
