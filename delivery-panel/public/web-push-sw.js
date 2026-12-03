/* No page cache or fetch interception: this worker only handles notification events. */
'use strict';
self.addEventListener('install', event => { event.waitUntil(self.skipWaiting()); });
self.addEventListener('activate', event => { event.waitUntil(self.clients.claim()); });
function database() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('delivery-completion-alerts', 2);
    request.onupgradeneeded = () => { for (const name of ['deliveries', 'settings']) if (!request.result.objectStoreNames.contains(name)) request.result.createObjectStore(name); };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(new Error('Notification store unavailable'));
  });
}
async function settings() {
  const db = await database();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('settings', 'readonly');
    const request = transaction.objectStore('settings').get('browser');
    transaction.oncomplete = () => { db.close(); resolve(request.result); };
    transaction.onerror = () => { db.close(); reject(new Error('Settings unavailable')); };
  });
}
function validNotice(value) {
  return value && Number.isSafeInteger(value.id) && value.id > 0 && Number.isSafeInteger(value.revision) && value.revision > 0
    && typeof value.placeName === 'string' && value.placeName.length <= 500 && typeof value.driverPhone === 'string'
    && (value.driverName === null || typeof value.driverName === 'string') && typeof value.completedAt === 'string' && Number.isFinite(Date.parse(value.completedAt));
}
async function claim(adminId, key, undo = false) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(['settings', 'deliveries'], 'readwrite');
    const owner = transaction.objectStore('settings').get('browser');
    let accepted = false;
    owner.onsuccess = () => {
      if (!owner.result?.enabled || owner.result.adminId !== adminId) return;
      const store = transaction.objectStore('deliveries');
      const scope = `delivery.completed-notifications.${adminId}`;
      const request = store.get(scope);
      request.onsuccess = () => {
        const entries = Array.isArray(request.result) ? request.result.filter(item => item && typeof item.key === 'string').slice(-200) : [];
        const previous = entries.find(item => item.key === key) || { key, sound: false, desktop: false };
        if (previous.desktop && !undo) return;
        accepted = true;
        store.put([...entries.filter(item => item.key !== key), { ...previous, desktop: !undo, sound: undo ? previous.sound : true }].slice(-200), scope);
      };
    };
    transaction.oncomplete = () => { db.close(); resolve(accepted); };
    transaction.onerror = transaction.onabort = () => { db.close(); reject(new Error('Notification claim failed')); };
  });
}
async function display(payload) {
  if (!payload || !Number.isSafeInteger(payload.adminId) || payload.adminId <= 0) return;
  const current = await settings();
  if (!current?.enabled || current.adminId !== payload.adminId) return;
  const test = payload.type === 'web-push.test';
  if (!test && (payload.type !== 'task.completed' || !validNotice(payload.notice))) return;
  const notice = payload.notice;
  const key = test ? null : `${notice.id}:${notice.revision}`;
  if (key && !await claim(payload.adminId, key)) return;
  try {
    await self.registration.showNotification(test ? 'آزمایش اعلان با تب بسته' : 'وظیفه انجام شد', {
      body: test ? 'این اعلان از سرور ارسال شده است؛ تب پنل می‌تواند بسته باشد.' : `${notice.driverName || notice.driverPhone} وظیفهٔ «${notice.placeName}» را انجام داد.`,
      tag: test ? `delivery-web-test-${payload.adminId}` : `delivery-completed-${payload.adminId}-${key}`,
      lang: 'fa', dir: 'rtl', requireInteraction: !test, silent: !current.sound,
      data: { adminId: payload.adminId, taskId: test ? null : notice.id },
    });
  } catch (error) { if (key) await claim(payload.adminId, key, true); throw error; }
  if (!test) for (const client of await self.clients.matchAll({ type: 'window', includeUncontrolled: true })) {
    const url = new URL(client.url);
    if (url.origin === self.location.origin && url.pathname === '/') client.postMessage({ type: 'WEB_PUSH_NOTICE', adminId: payload.adminId, notice });
  }
}
self.addEventListener('push', event => {
  let payload;
  try { payload = event.data?.json(); } catch { return; }
  event.waitUntil(display(payload));
});
self.addEventListener('message', event => {
  if (event.origin !== self.location.origin || event.data?.type !== 'DISPLAY_COMPLETION') return;
  event.waitUntil(display({ ...event.data, type: 'task.completed' }));
});
self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil((async () => {
    const data = event.notification.data;
    const current = await settings();
    if (!current?.enabled || current.adminId !== data?.adminId) return;
    const url = new URL('/', self.location.origin);
    if (Number.isSafeInteger(data.taskId) && data.taskId > 0) url.searchParams.set('completedTask', String(data.taskId));
    for (const client of await self.clients.matchAll({ type: 'window', includeUncontrolled: true })) {
      const existing = new URL(client.url);
      if (existing.origin === url.origin && existing.pathname === '/') {
        await client.navigate(url.href); await client.focus(); return;
      }
    }
    await self.clients.openWindow(url.href);
  })());
});
