import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createECDH, randomBytes } from 'node:crypto';
import { readFile, mkdir } from 'node:fs/promises';
import { resolve, extname, sep, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../dist');
const output = resolve(root, '../../artifacts/admin-web-push');
await mkdir(output, { recursive: true });
const server = createServer(async (request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname;
  const filename = resolve(root, path === '/' ? 'index.html' : path.replace(/^\/+/, ''));
  if (!filename.startsWith(root + sep)) { response.writeHead(403).end(); return; }
  try { response.setHeader('Content-Type', ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2' })[extname(filename)] || 'application/octet-stream'); response.end(await readFile(filename)); }
  catch { response.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = process.env.PANEL_URL || `http://127.0.0.1:${server.address().port}`;
const browser = await chromium.launch({ ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}), headless: true });
const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce', permissions: ['notifications'] });
const curve = createECDH('prime256v1'); curve.generateKeys();
const publicKey = curve.getPublicKey().toString('base64url');
const subscription = { endpoint: 'https://fcm.googleapis.com/fcm/send/browser-fixture', keys: { p256dh: publicKey, auth: randomBytes(16).toString('base64url') } };
await context.addInitScript(({ publicKey, subscription }) => {
  if (location.protocol !== 'http:' && location.protocol !== 'https:') return;
  if (!sessionStorage.getItem('__fixture_logged_out')) sessionStorage.setItem('delivery_admin_token', 'web-push-browser-fixture');
  const fake = () => ({ ...subscription, options: { applicationServerKey: Uint8Array.from(atob(publicKey.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0)).buffer },
    toJSON: () => subscription, unsubscribe: async () => { localStorage.removeItem('__fixture_subscription'); return true; } });
  // Only the external push provider registration is stubbed. Worker, permission,
  // IndexedDB, PushEvent dispatch and showNotification use the real browser.
  PushManager.prototype.subscribe = async () => { localStorage.setItem('__fixture_subscription', 'yes'); return fake(); };
  PushManager.prototype.getSubscription = async () => localStorage.getItem('__fixture_subscription') ? fake() : null;
}, { publicKey, subscription });
const users = [{ id: 1, fullName: 'مدیر آزمایش', phone: '09000000001', role: 'ADMIN', isActive: 1 }];
const timestamp = new Date().toISOString();
const task = { id: 42, driverId: 2, driverName: 'پیک آزمایش', driverPhone: '09000000002', placeId: 5, placeName: 'آریا پارت', latitude: 35.7, longitude: 51.4, status: 'pending', revision: 1, assignedAt: timestamp, completedAt: null, updatedAt: timestamp };
const notice = { ...task, revision: 2, status: 'completed', completedAt: new Date().toISOString() };
let tasks = [task], subscriptions = 0, unsubscriptions = 0, queuedTests = 0;
const sockets = new Set(), errors = [];
context.on('page', page => page.on('pageerror', error => errors.push(error.message)));
await context.routeWebSocket('**/socket.io/**', socket => {
  sockets.add(socket); socket.send('0' + JSON.stringify({ sid: 'web-push-fixture', upgrades: [], pingInterval: 25000, pingTimeout: 20000, maxPayload: 1000000 }));
  socket.onMessage(message => { if (String(message).startsWith('40')) socket.send('40' + JSON.stringify({ sid: 'authenticated-fixture' })); if (message === '2') socket.send('3'); });
  socket.onClose(() => sockets.delete(socket));
});
await context.route('**/api/**', async route => {
  const request = route.request(), path = new URL(request.url()).pathname;
  let data;
  if (path === '/api/auth/me') data = users[0];
  else if (path === '/api/users') data = users;
  else if (path === '/api/places' || path === '/api/locations/latest') data = [];
  else if (path === '/api/tasks/capabilities') data = { descriptions: true };
  else if (path === '/api/tasks') data = tasks;
  else if (path === '/api/web-push/config') data = { publicKey };
  else if (path === '/api/web-push/subscription') { if (request.method() === 'POST') subscriptions++; else unsubscriptions++; data = null; }
  else if (path === '/api/web-push/test') { queuedTests++; data = { queued: true, delaySeconds: 5 }; }
  else throw new Error('Unexpected API request: ' + path);
  await route.fulfill({ json: { success: true, data } });
});
async function waitFor(fn, description, timeout = 10000) { const until = Date.now() + timeout; while (Date.now() < until) { if (await fn()) return; await new Promise(resolve => setTimeout(resolve, 50)); } throw new Error('Timed out: ' + description); }
const helper = await context.newPage(); await helper.goto('about:blank');
const cdp = await context.newCDPSession(helper);
let registrationId, versionId;
cdp.on('ServiceWorker.workerRegistrationUpdated', ({ registrations }) => { for (const registration of registrations) if (registration.scopeURL === new URL('/', origin).href && !registration.isDeleted) registrationId = registration.registrationId; });
cdp.on('ServiceWorker.workerVersionUpdated', ({ versions }) => { for (const version of versions) if (version.registrationId === registrationId && version.status === 'activated') versionId = version.versionId; });
await cdp.send('ServiceWorker.enable');
async function push(payload) {
  await cdp.send('ServiceWorker.deliverPushMessage', { origin: new URL(origin).origin, registrationId, data: JSON.stringify(payload) });
}
const worker = () => context.serviceWorkers().find(worker => worker.url().endsWith('/web-push-sw.js'));
async function notices() { return worker().evaluate(() => self.__shown || []); }
try {
  let page = await context.newPage(); await page.goto(origin);
  await page.locator('.connection-badge.connected').waitFor();
  await page.locator('.task-notifications-toggle').click();
  if (await page.getByRole('button', { name: 'فعال‌سازی اعلان و صدا', exact: true }).isEnabled()) await page.getByRole('button', { name: 'فعال‌سازی اعلان و صدا', exact: true }).click();
  await page.getByText('اعلان با تب بسته فعال است؛', { exact: false }).waitFor();
  assert.ok(subscriptions >= 1);
  await waitFor(() => registrationId && worker(), 'real service worker registration');
  await worker().evaluate(() => {
    self.__shown = [];
    const show = self.registration.showNotification.bind(self.registration);
    self.registration.showNotification = async (title, options) => {
      await show(title, options);
      self.__shown.push({ title, ...options });
    };
  });
  tasks = [notice];
  for (const socket of sockets) socket.send('42' + JSON.stringify(['task:completed', notice]));
  await waitFor(async () => (await notices()).some(item => item.tag === 'delivery-completed-1-42:2'), 'open page delivery through worker');
  await push({ type: 'task.completed', adminId: 1, notice });
  await page.waitForTimeout(300);
  assert.equal((await notices()).filter(item => item.tag === 'delivery-completed-1-42:2').length, 1);
  await page.getByRole('button', { name: 'آزمایش اعلان', exact: true }).click();
  await waitFor(() => queuedTests === 1, 'server-side delayed test enqueue');
  await page.getByText('آزمایش در صف ارسال است؛', { exact: false }).waitFor();
  await page.screenshot({ path: resolve(output, 'notification-settings.png'), fullPage: true });
  const other = await context.newPage(); await other.goto(origin);
  await other.locator('.connection-badge.connected').waitFor();
  await page.getByRole('button', { name: 'بی‌صدا کردن اعلان‌ها', exact: true }).click();
  await page.waitForTimeout(100);
  await page.close(); await other.close();
  assert.deepEqual(context.pages(), [helper], 'All panel tabs are closed.');
  const closedNotice = { ...notice, id: 43, placeName: 'مقصد با تب بسته' };
  await push({ type: 'task.completed', adminId: 1, notice: closedNotice });
  await waitFor(async () => (await notices()).some(item => item.tag === 'delivery-completed-1-43:2'), 'OS notification with every panel tab closed');
  const closed = (await notices()).find(item => item.tag === 'delivery-completed-1-43:2');
  assert.match(closed.body, /پیک آزمایش/); assert.match(closed.body, /مقصد با تب بسته/); assert.equal(closed.silent, true);
  await push({ type: 'web-push.test', adminId: 1 });
  await waitFor(async () => (await notices()).some(item => item.title === 'آزمایش اعلان با تب بسته'), 'remote server-test event with closed panel');
  const count = (await notices()).length;
  await push({ type: 'task.completed', adminId: 99, notice: { ...notice, id: 44 } });
  await push({ type: 'task.completed', adminId: 1, notice: { ...notice, id: -1 } });
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal((await notices()).length, count);
  console.log('PASS: real Chrome worker shows the OS notification API with all panel tabs closed; open-page/remote deliveries share one ledger; mute, invalid payloads, and account scoping work.');
  // Headless Windows does not retain visible OS notices in getNotifications().
  // Exercise the real click handler with the recorded notification's safe data.
  tasks = [notice, closedNotice];
  await worker().evaluate(async () => {
    self.clients.openWindow = async url => { self.__clickedUrl = url; return null; };
    const notification = self.__shown.find(item => item.tag === 'delivery-completed-1-43:2');
    const promises = [], event = new ExtendableEvent('notificationclick');
    Object.defineProperty(event, 'notification', { value: { ...notification, close() {} } });
    event.waitUntil = value => promises.push(value);
    self.dispatchEvent(event); await Promise.all(promises);
  });
  const clickedUrl = await worker().evaluate(() => self.__clickedUrl);
  assert.equal(new URL(clickedUrl).origin, new URL(origin).origin);
  assert.equal(new URL(clickedUrl).searchParams.get('completedTask'), '43');
  page = await context.newPage(); await page.goto(clickedUrl);
  await page.locator('#task-43.task-highlighted').waitFor();
  assert.equal(new URL(page.url()).searchParams.has('completedTask'), false);
  await page.locator('.task-notifications-toggle').click();
  await page.getByRole('button', { name: 'خاموش‌کردن اعلان با تب بسته', exact: true }).waitFor();
  await page.getByRole('button', { name: 'خاموش‌کردن اعلان با تب بسته', exact: true }).click();
  await waitFor(() => unsubscriptions >= 1, 'subscription removal');
  const disabledCount = (await notices()).length;
  await push({ type: 'task.completed', adminId: 1, notice: { ...notice, id: 45 } });
  await page.waitForTimeout(200); assert.equal((await notices()).length, disabledCount);
  await page.getByRole('button', { name: 'فعال‌سازی اعلان و صدا', exact: true }).click();
  await page.getByRole('button', { name: 'خاموش‌کردن اعلان با تب بسته', exact: true }).waitFor();
  await page.getByRole('button', { name: 'خروج', exact: false }).click();
  await waitFor(() => unsubscriptions >= 2, 'logout unsubscribes background push');
  await push({ type: 'task.completed', adminId: 1, notice: { ...notice, id: 46 } });
  await page.waitForTimeout(200); assert.equal((await notices()).length, disabledCount);
  assert.deepEqual(errors, []);
  console.log('PASS: notification click opens and focuses the correct task; explicit disable and logout remove the subscription, close notices and suppress queued events. External transport registration is mocked; physical OS presentation is not verified.');
} catch (error) {
  if (worker()) console.log(await worker().evaluate(async () => ({ permission: Notification.permission, settings: await settings(), notifications: (await self.registration.getNotifications()).map(item => item.tag), ledger: await new Promise(resolve => { const r = indexedDB.open('delivery-completion-alerts', 2); r.onsuccess = () => { const q = r.result.transaction('deliveries').objectStore('deliveries').get('delivery.completed-notifications.1'); q.onsuccess = () => resolve(q.result); }; }) })));
  console.log(JSON.stringify({ registrationId, versionId, subscriptions, errors, pages: await Promise.all(context.pages().map(page => page.evaluate(() => ({ url: location.href, permission: Notification.permission, text: document.querySelector('.task-notifications')?.textContent })))) }));
  throw error;
} finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }
