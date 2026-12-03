import { createHash, ECDH, randomUUID } from 'node:crypto';
import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import type { PushSubscription, RequestOptions } from 'web-push';
import pool from '../config/database.js';

export const webPushTransport = {
  keys: async () => (await import('web-push')).generateVAPIDKeys(),
  send: async (subscription: PushSubscription, payload: string, options: RequestOptions) =>
    (await import('web-push')).sendNotification(subscription, payload, options),
};
const endpointHash = (endpoint: string) => createHash('sha256').update(endpoint).digest('hex');
export function validWebPushEndpoint(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2048) return false;
  try {
    const url = new URL(value);
    const allowed = ['fcm.googleapis.com', 'updates.push.services.mozilla.com', 'push.services.mozilla.com', 'web.push.apple.com'].includes(url.hostname)
      || (url.hostname.endsWith('.notify.windows.com') && url.hostname !== '.notify.windows.com');
    return allowed && url.protocol === 'https:' && !url.username && !url.password && !url.port && !url.hash && url.href === value;
  } catch { return false; }
}
export function validWebSubscription(value: unknown): value is PushSubscription {
  const subscription = value as Partial<PushSubscription> | null;
  if (!subscription || !validWebPushEndpoint(subscription.endpoint)) return false;
  const { p256dh, auth } = subscription.keys || {};
  if (typeof p256dh !== 'string' || !/^[A-Za-z0-9_-]{87}$/.test(p256dh)
    || typeof auth !== 'string' || !/^[A-Za-z0-9_-]{22}$/.test(auth)) return false;
  try {
    const key = Buffer.from(p256dh, 'base64url');
    return key.length === 65 && key[0] === 4 && Buffer.from(auth, 'base64url').length === 16
      && ECDH.convertKey(key, 'prime256v1').length === 65;
  } catch { return false; }
}

interface VapidKeys extends RowDataPacket { publicKey: string; privateKey: string }
let keysPromise: Promise<VapidKeys> | null = null;
async function vapidKeys() {
  if (!keysPromise) keysPromise = (async () => {
    const [existing] = await pool.query<VapidKeys[]>('SELECT public_key AS publicKey, private_key AS privateKey FROM web_push_keys WHERE id = 1');
    if (existing[0]) return existing[0];
    const keys = await webPushTransport.keys();
    await pool.execute('INSERT IGNORE INTO web_push_keys (id, public_key, private_key) VALUES (1, ?, ?)', [keys.publicKey, keys.privateKey]);
    const [stored] = await pool.query<VapidKeys[]>('SELECT public_key AS publicKey, private_key AS privateKey FROM web_push_keys WHERE id = 1');
    if (!stored[0]) throw new Error('Web push keys unavailable');
    return stored[0];
  })().catch(() => {
    keysPromise = null;
    // Driver errors can embed SQL values; never forward a private-key INSERT error.
    throw new Error('Server browser notification keys unavailable');
  });
  return keysPromise;
}
export async function webPushPublicKey() { return (await vapidKeys()).publicKey; }

export async function registerWebSubscription(userId: number, subscription: PushSubscription) {
  await vapidKeys();
  await pool.execute(`INSERT INTO web_push_subscriptions (user_id, endpoint_hash, endpoint, p256dh, auth_key)
    VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE
    revision = IF(user_id <> VALUES(user_id) OR p256dh <> VALUES(p256dh) OR auth_key <> VALUES(auth_key), revision + 1, revision),
    user_id = VALUES(user_id), endpoint = VALUES(endpoint), p256dh = VALUES(p256dh), auth_key = VALUES(auth_key), updated_at = CURRENT_TIMESTAMP`,
  [userId, endpointHash(subscription.endpoint), subscription.endpoint, subscription.keys.p256dh, subscription.keys.auth]);
}
export async function unregisterWebSubscription(userId: number, endpoint: string) {
  await pool.execute('DELETE FROM web_push_subscriptions WHERE user_id = ? AND endpoint_hash = ?', [userId, endpointHash(endpoint)]);
}

interface Completion { id: number; revision: number; driverName: string | null; driverPhone: string; placeName: string; completedAt: Date | string | null }
export async function queueWebCompletion(connection: PoolConnection, task: Completion) {
  const notice = { id: task.id, revision: task.revision, driverName: task.driverName,
    driverPhone: task.driverPhone, placeName: task.placeName, completedAt: task.completedAt };
  await connection.execute(`INSERT IGNORE INTO web_push_jobs (subscription_id, subscription_revision, event_key, payload)
    SELECT s.id, s.revision, ?, JSON_OBJECT('type', 'task.completed', 'adminId', s.user_id, 'notice', JSON_EXTRACT(?, '$'))
    FROM web_push_subscriptions s INNER JOIN users u ON u.id = s.user_id WHERE u.role = 'ADMIN' AND u.is_active = 1`,
  [`${task.id}:${task.revision}`, JSON.stringify(notice)]);
}

export class WebPushError extends Error { constructor(readonly status: number, message: string) { super(message); } }
const tests = new Map<number, number>();
export async function queueWebPushTest(userId: number, endpoint: string) {
  const now = Date.now();
  for (const [id, at] of tests) if (now - at > 30_000) tests.delete(id);
  if (tests.has(userId) || tests.size >= 1000) throw new WebPushError(429, 'برای آزمایش دوباره ۳۰ ثانیه صبر کنید.');
  tests.set(userId, now);
  const [result] = await pool.execute<import('mysql2').ResultSetHeader>(`INSERT INTO web_push_jobs
    (subscription_id, subscription_revision, event_key, payload, available_at)
    SELECT s.id, s.revision, ?, JSON_OBJECT('type', 'web-push.test', 'adminId', s.user_id), CURRENT_TIMESTAMP + INTERVAL 5 SECOND
    FROM web_push_subscriptions s WHERE s.user_id = ? AND s.endpoint_hash = ?`, [`test:${randomUUID()}`, userId, endpointHash(endpoint)]);
  if (!result.affectedRows) throw new WebPushError(409, 'ابتدا اعلان با تب بسته را برای این مرورگر فعال کنید.');
}

interface Job extends RowDataPacket { id: number; attempts: number; lease: string; payload: string | object; created_at: Date;
  subscriptionId: number; expectedRevision: number; revision: number; active: number; role: string; endpoint: string; p256dh: string; auth: string }
async function claimJobs() {
  const connection = await pool.getConnection();
  try {
    await connection.beginTransaction();
    const [jobs] = await connection.query<(RowDataPacket & { id: number; attempts: number })[]>(`SELECT id, attempts FROM web_push_jobs
      WHERE state = 'pending' AND available_at <= CURRENT_TIMESTAMP AND (locked_until IS NULL OR locked_until < CURRENT_TIMESTAMP)
      ORDER BY id LIMIT 10 FOR UPDATE`);
    const lease = randomUUID();
    for (const job of jobs) await connection.execute(`UPDATE web_push_jobs SET lease_id = ?, locked_until = CURRENT_TIMESTAMP + INTERVAL 90 SECOND,
      attempts = attempts + 1 WHERE id = ?`, [lease, job.id]);
    await connection.commit();
    return jobs.map(job => ({ ...job, lease, attempts: job.attempts + 1 }));
  } catch (error) { await connection.rollback(); throw error; }
  finally { connection.release(); }
}
async function finish(id: number, lease: string, state: 'pending' | 'accepted' | 'failed', error: string | null = null, delay = 0) {
  await pool.execute(`UPDATE web_push_jobs SET state = ?, last_error = ?, available_at = CURRENT_TIMESTAMP + INTERVAL ? SECOND,
    lease_id = NULL, locked_until = NULL WHERE id = ? AND lease_id = ?`, [state, error, delay, id, lease]);
}
export async function processWebPushJobs() {
  const jobs = await claimJobs();
  if (!jobs.length) return;
  const keys = await vapidKeys();
  for (let offset = 0; offset < jobs.length; offset += 5) await Promise.all(jobs.slice(offset, offset + 5).map(async job => {
    const [rows] = await pool.execute<Job[]>(`SELECT j.payload, j.created_at, j.subscription_revision AS expectedRevision,
      s.id AS subscriptionId, s.revision, s.endpoint, s.p256dh, s.auth_key AS auth, u.role, u.is_active AS active
      FROM web_push_jobs j INNER JOIN web_push_subscriptions s ON s.id = j.subscription_id INNER JOIN users u ON u.id = s.user_id
      WHERE j.id = ? AND j.lease_id = ?`, [job.id, job.lease]);
    const row = rows[0];
    if (!row || !row.active || row.role !== 'ADMIN' || row.revision !== row.expectedRevision || Date.now() - new Date(row.created_at).getTime() > 86400_000) {
      await finish(job.id, job.lease, 'failed', 'InactiveOrStale'); return;
    }
    if (!validWebSubscription({ endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } })) {
      await finish(job.id, job.lease, 'failed', 'InvalidSubscription'); return;
    }
    try {
      await webPushTransport.send({ endpoint: row.endpoint, keys: { p256dh: row.p256dh, auth: row.auth } },
        typeof row.payload === 'string' ? row.payload : JSON.stringify(row.payload),
        { TTL: 86400, urgency: 'high', timeout: 10_000, vapidDetails: { subject: 'https://peik.ydsp.ir', ...keys } });
      await finish(job.id, job.lease, 'accepted');
    } catch (cause) {
      const code = Number((cause as { statusCode?: number }).statusCode || 0);
      if (code === 404 || code === 410) {
        await pool.execute('DELETE FROM web_push_subscriptions WHERE id = ? AND revision = ?', [row.subscriptionId, row.revision]);
      } else {
        const retry = job.attempts < 8 && (!code || code === 408 || code === 429 || code >= 500);
        await finish(job.id, job.lease, retry ? 'pending' : 'failed', code ? `HTTP_${code}` : 'PushNetworkError', Math.min(3600, 5 * 2 ** job.attempts));
      }
    }
  }));
}
let running = false, warnedAt = 0, cleanedAt = 0;
export async function wakeWebPushWorker() {
  if (running) return;
  running = true;
  try {
    await processWebPushJobs();
    if (Date.now() - cleanedAt > 3600_000) {
      await pool.query('DELETE FROM web_push_jobs WHERE created_at < CURRENT_TIMESTAMP - INTERVAL 7 DAY LIMIT 1000');
      cleanedAt = Date.now();
    }
  }
  catch { if (Date.now() - warnedAt > 300_000) { console.warn('Browser notification queue unavailable; check migration 005 and database connectivity.'); warnedAt = Date.now(); } }
  finally { running = false; }
}
export function startWebPushWorker() {
  const timer = setInterval(() => { void wakeWebPushWorker(); }, 5000); timer.unref(); void wakeWebPushWorker();
  return () => clearInterval(timer);
}
