import { api } from '../api';
import { browserPushSettings } from '../utils/completionDeliveryStore';
import type { TaskCompletionNotice } from '../utils/taskCompletion';

let generation = 0;
async function subscriptionLock<T>(action: () => Promise<T>): Promise<T> {
  return navigator.locks?.request ? navigator.locks.request('delivery.browser-push', action) : action();
}
function changed() {
  window.dispatchEvent(new Event('browser-push-changed'));
  try { localStorage.setItem('delivery.browser-push-changed', `${Date.now()}:${Math.random()}`); } catch {}
}
export const supportsBrowserPush = () => window.isSecureContext && 'serviceWorker' in navigator && 'PushManager' in window && typeof Notification !== 'undefined';
const keyBytes = (key: string) => Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0));
async function worker() {
  const registration = await navigator.serviceWorker.register('/web-push-sw.js', { scope: '/', updateViaCache: 'none' });
  if (registration.active) return registration;
  await new Promise<void>((resolve, reject) => {
    const pending = registration.installing || registration.waiting;
    const timeout = window.setTimeout(() => { pending?.removeEventListener('statechange', changed); reject(new Error('فعال‌سازی اعلان پس‌زمینه کامل نشد؛ دوباره تلاش کنید.')); }, 10_000);
    const changed = () => {
      if (pending?.state === 'activated') { clearTimeout(timeout); pending.removeEventListener('statechange', changed); resolve(); }
      else if (pending?.state === 'redundant') { clearTimeout(timeout); pending.removeEventListener('statechange', changed); reject(new Error('مرورگر اعلان پس‌زمینه را فعال نکرد.')); }
    };
    pending?.addEventListener('statechange', changed); changed();
  });
  return registration;
}
async function subscribe(registration: ServiceWorkerRegistration, publicKey: string) {
  let expired = false;
  let timer: ReturnType<typeof setTimeout>;
  const pending = registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) });
  void pending.then(subscription => {
    if (expired) void subscriptionLock(async () => {
      if (!(await browserPushSettings())?.enabled) await subscription.unsubscribe();
    }).catch(() => {});
  }).catch(() => {});
  try {
    return await Promise.race([pending, new Promise<never>((_, reject) => {
      timer = setTimeout(() => { expired = true; reject(new Error('اتصال به سرویس اعلان مرورگر زمان‌بر شد؛ اتصال اینترنت را بررسی و دوباره تلاش کنید.')); }, 20_000);
    })]);
  } finally { clearTimeout(timer!); }
}

export async function enableBrowserPush(token: string, adminId: number, sound: boolean, explicit: boolean) {
  if (!supportsBrowserPush()) throw new Error('اعلان با تب بسته در این مرورگر در دسترس نیست.');
  const attempt = generation;
  return subscriptionLock(async () => {
    if (attempt !== generation) return false;
    const previous = await browserPushSettings();
    if (!explicit && (!previous?.enabled || previous.adminId !== adminId)) return false;
    if (Notification.permission !== 'granted') throw new Error('ابتدا اجازهٔ اعلان این سایت را در مرورگر فعال کنید.');
    const [registration, config] = await Promise.all([worker(), api.webPushConfig(token)]);
    if (attempt !== generation) return false;
    let subscription = await registration.pushManager.getSubscription();
    if (subscription && subscription.options.applicationServerKey
      && new Uint8Array(subscription.options.applicationServerKey).toString() !== keyBytes(config.publicKey).toString()) {
      await subscription.unsubscribe(); subscription = null;
    }
    subscription ??= await subscribe(registration, config.publicKey);
    if (attempt !== generation) { await subscription.unsubscribe(); return false; }
    await api.subscribeWebPush(token, subscription.toJSON());
    if (attempt !== generation) { await api.unsubscribeWebPush(token, subscription.endpoint).catch(() => {}); await subscription.unsubscribe(); return false; }
    await browserPushSettings(() => ({ adminId, enabled: true, sound }));
    changed();
    return true;
  });
}

export async function restoreBrowserPush(token: string, adminId: number, sound: boolean) {
  if (!supportsBrowserPush()) return false;
  await subscriptionLock(async () => {
    const current = await browserPushSettings();
    if (current?.enabled && current.adminId !== adminId) {
      await browserPushSettings(() => ({ adminId: null, enabled: false, sound: true }));
      const registration = await navigator.serviceWorker.getRegistration('/');
      await registration?.pushManager.getSubscription().then(subscription => subscription?.unsubscribe());
      for (const notification of await registration?.getNotifications() || []) notification.close();
      changed();
    }
  });
  return enableBrowserPush(token, adminId, sound, false);
}

export function disableBrowserPush(token: string | null, adminId: number | undefined) {
  generation++;
  return subscriptionLock(async () => {
    if (!supportsBrowserPush()) return;
    const current = await browserPushSettings();
    if (adminId !== undefined && current?.adminId !== adminId) return;
    await browserPushSettings(previous => ({ adminId: null, enabled: false, sound: previous?.sound ?? true }));
    changed();
    const registration = await navigator.serviceWorker.getRegistration('/');
    const subscription = await registration?.pushManager.getSubscription();
    if (subscription) {
      if (token) await api.unsubscribeWebPush(token, subscription.endpoint).catch(() => {});
      await subscription.unsubscribe();
    }
    for (const notification of await registration?.getNotifications() || []) notification.close();
  });
}

export async function setBrowserPushSound(adminId: number | undefined, sound: boolean) {
  await browserPushSettings(previous => previous && previous.adminId === adminId ? { ...previous, sound } : previous || { adminId: null, enabled: false, sound });
}
export async function displayBrowserCompletion(adminId: number, notice: TaskCompletionNotice) {
  const registration = await navigator.serviceWorker.getRegistration('/');
  if (!registration?.active) return false;
  registration?.active?.postMessage({ type: 'DISPLAY_COMPLETION', adminId, notice });
  return true;
}
export async function testBrowserPush(token: string) {
  const registration = await navigator.serviceWorker.getRegistration('/');
  const subscription = await registration?.pushManager.getSubscription();
  if (!subscription) throw new Error('ابتدا اعلان با تب بسته را فعال کنید.');
  return api.testWebPush(token, subscription.endpoint);
}
