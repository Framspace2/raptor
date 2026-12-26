// Service worker di Raptor: notifiche push dei promemoria e copia
// dell'interfaccia per aprire l'app anche senza rete.
const CACHE = 'raptor-v63';
const SHELL = ['/', '/index.html', '/css/tokens.css', '/css/app.css', '/js/ical.js', '/js/model.js', '/js/ricorrenza.js', '/js/calendario.js', '/js/board.js', '/js/templates.js', '/js/plan.js', '/js/store.js', '/js/parse.js', '/js/filtri.js', '/js/gesto.js', '/js/barra.js', '/js/foglio.js', '/js/activity.js', '/js/bulk.js', '/js/importer.js', '/js/backup.js', '/js/selettore-data.js', '/js/selettore-ora.js', '/js/app.js', '/manifest.json', '/icons/icon.svg', '/icons/mark.svg', '/icons/icon-192.png', '/fonts/SpaceGrotesk%5Bwght%5D.woff2', '/login.html', '/guida.html',
  '/img/raptor/raptor-corre-scuro.gif', '/img/raptor/raptor-corre-chiaro.gif', '/img/raptor/raptor-frena-scuro.gif', '/img/raptor/raptor-frena-chiaro.gif', '/img/raptor/raptor-ruggisce-scuro.gif', '/img/raptor/raptor-ruggisce-chiaro.gif', '/img/raptor/raptor-aspetta-scuro.gif', '/img/raptor/raptor-aspetta-chiaro.gif', '/img/raptor/raptor-dorme-scuro.gif', '/img/raptor/raptor-dorme-chiaro.gif',
  '/img/raptor/raptor-aspetta-scuro-piccolo.gif', '/img/raptor/raptor-aspetta-chiaro-piccolo.gif', '/img/raptor/raptor-ruggisce-scuro-piccolo.gif', '/img/raptor/raptor-ruggisce-chiaro-piccolo.gif'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).catch(() => {}).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

// Rete prima, copia in cache se offline. Le API non passano dalla cache.
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/') || url.pathname.startsWith('/auth/')) return;
  e.respondWith(fetch(e.request).then((res) => {
    if (res.ok && !res.redirected) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
    return res;
  // Senza rete: la copia; la pagina dell'app solo per le navigazioni (a un
  // font o a un'immagine mancanti non si risponde con l'HTML).
  }).catch(() => caches.match(e.request).then((r) => r || (e.request.mode === 'navigate' ? caches.match('/index.html') : Response.error()))));
});

self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data.json(); } catch { d = { title: 'Raptor', body: e.data && e.data.text() }; }
  const alarm = !!d.alarm;
  const opts = {
    body: d.body || '',
    tag: d.tag || 'raptor',
    renotify: true,
    requireInteraction: alarm,
    icon: '/icons/icon-192.png',
    badge: '/icons/badge.png',
    vibrate: alarm ? [600, 300, 600, 300, 600, 300, 600, 300, 600] : [200, 100, 200],
    data: { taskId: d.taskId || null, reminders: d.reminders, keep: d.keep, alarm },
    actions: d.taskId ? [{ action: 'done', title: 'Fatto' }, { action: 'snooze', title: 'Tra 10 min' }] : [],
  };
  e.waitUntil((async () => {
    await self.registration.showNotification(d.title || 'Raptor', opts);
    if (alarm) {
      const cs = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      for (const c of cs) c.postMessage({ type: 'alarm', taskId: d.taskId, reminders: d.reminders, eventId: d.eventId, title: d.title, body: d.body });
    }
  })());
});

self.addEventListener('notificationclick', (e) => {
  const n = e.notification;
  const id = n.data && n.data.taskId;
  n.close();
  e.waitUntil((async () => {
    if (id && (e.action === 'done' || e.action === 'snooze')) {
      const r = await fetch(`/api/tasks/${encodeURIComponent(id)}/${e.action}`, {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(e.action === 'snooze' ? { minutes: 10, reminders: n.data.reminders } : {}),
      }).catch(() => null);
      if (!r || !r.ok) {
        await self.registration.showNotification(n.title, {
          body: r && r.status === 403 ? 'Non salvato: puoi solo leggere questo task.' : r && r.status === 404 ? 'Non salvato: il task non c’è più.' : 'Non salvato: apri Raptor e riprova.',
          tag: n.tag, icon: '/icons/icon-192.png', badge: '/icons/badge.png', data: n.data,
        });
      } else if (e.action === 'done') {
        // Con «Fatto» gli altri promemoria del task già arrivati non servono più. Restano i
        // commenti e l'istante preciso di un ricorrente (keep).
        for (const x of await self.registration.getNotifications()) if (x.data && x.data.taskId === id && x.data.reminders && !x.data.keep) x.close();
      }
      const cs = await self.clients.matchAll({ type: 'window' });
      for (const c of cs) c.postMessage({ type: 'sync' });
      return;
    }
    const cs = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    if (cs.length) return cs[0].focus();
    return self.clients.openWindow('/');
  })());
});
