const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { createECDH, randomBytes } = require('node:crypto');
const express = require('express');
const jwt = require('jsonwebtoken');
Object.assign(process.env, { DB_HOST: 'unused-test-host', DB_USER: 'test', DB_NAME: 'test', JWT_SECRET: 'web-push-tests-secret-at-least-thirty-two-characters' });
const pool = require('../dist/config/database.js').default;
const push = require('../dist/services/web-push.service.js');
push.wakeWebPushWorker = async () => {};
const curve = createECDH('prime256v1'); curve.generateKeys();
const subscription = { endpoint: 'https://fcm.googleapis.com/fcm/send/browser-fixture', keys: { p256dh: curve.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') } };
let storedKeys, keyGenerations = 0, server, base, subscriptions, jobs, deliveries, sent, failure, clock;
push.webPushTransport.keys = async () => {
  keyGenerations++;
  return { publicKey: curve.getPublicKey().toString('base64url'), privateKey: curve.getPrivateKey().toString('base64url') };
};
push.webPushTransport.send = async (target, payload, options) => {
  sent.push({ target, payload: JSON.parse(payload), options });
  if (failure) throw failure;
  return { statusCode: 201 };
};
const normalize = sql => sql.replace(/\s+/g, ' ').trim();
pool.query = async statement => {
  assert.match(statement, /^SELECT public_key/);
  return [[storedKeys].filter(Boolean)];
};
pool.execute = async (statement, values) => {
  const sql = normalize(statement);
  if (sql.includes('FROM users WHERE id')) {
    const id = Number(values[0]);
    return [[{ id, role: id === 2 ? 'DRIVER' : 'ADMIN', is_active: id === 4 ? 0 : 1, phone: '09000000000', full_name: 'Test' }]];
  }
  if (sql.startsWith('INSERT IGNORE INTO web_push_keys')) {
    storedKeys ??= { publicKey: values[0], privateKey: values[1] }; return [{ affectedRows: 1 }];
  }
  if (sql.startsWith('INSERT INTO web_push_subscriptions')) {
    assert.match(sql, /revision = IF\(user_id <> VALUES\(user_id\)/);
    subscriptions.set(values[2], { userId: values[0], hash: values[1] }); return [{ affectedRows: 1 }];
  }
  if (sql.startsWith('DELETE FROM web_push_subscriptions WHERE user_id')) {
    for (const [endpoint, item] of subscriptions) if (item.userId === values[0] && item.hash === values[1]) subscriptions.delete(endpoint);
    return [{ affectedRows: 1 }];
  }
  if (sql.startsWith('INSERT INTO web_push_jobs')) {
    assert.match(sql, /s.user_id = \? AND s.endpoint_hash = \?/);
    return [{ affectedRows: [...subscriptions.values()].some(item => item.userId === values[1] && item.hash === values[2]) ? 1 : 0 }];
  }
  if (sql.startsWith('SELECT j.payload')) return [[deliveries.get(values[0])].filter(Boolean)];
  if (sql.startsWith('UPDATE web_push_jobs SET state')) {
    const [state, error, delay, id, lease] = values;
    const job = jobs.get(id);
    if (job?.lease === lease) Object.assign(job, { state, error, available: clock + delay, locked: 0 });
    return [{ affectedRows: 1 }];
  }
  if (sql.startsWith('DELETE FROM web_push_subscriptions WHERE id')) {
    for (const [id, row] of deliveries) if (row.subscriptionId === values[0] && row.revision === values[1]) { deliveries.delete(id); jobs.delete(id); }
    return [{ affectedRows: 1 }];
  }
  throw new Error('Unexpected SQL: ' + sql);
};
pool.getConnection = async () => ({
  beginTransaction: async () => {}, commit: async () => {}, rollback: async () => {}, release: () => {},
  query: async sql => {
    assert.match(sql, /LIMIT 10 FOR UPDATE/);
    return [[...jobs.values()].filter(job => job.state === 'pending' && job.available <= clock && job.locked <= clock).map(job => ({ ...job }))];
  },
  execute: async (sql, [lease, id]) => {
    assert.match(sql, /INTERVAL 90 SECOND/);
    const job = jobs.get(id); Object.assign(job, { lease, attempts: job.attempts + 1, locked: clock + 90 }); return [{ affectedRows: 1 }];
  },
});
before(async () => {
  const app = express(); app.use(express.json()); app.use('/api/web-push', require('../dist/routes/web-push.routes.js').default);
  server = await new Promise(resolve => { const listener = app.listen(0, '127.0.0.1', () => resolve(listener)); });
  base = `http://127.0.0.1:${server.address().port}/api/web-push`;
});
beforeEach(() => { subscriptions = new Map(); jobs = new Map(); deliveries = new Map(); sent = []; failure = null; clock = 0; });
after(async () => { await new Promise(resolve => server.close(resolve)); await pool.end(); });
async function request(path, userId = 1, method = 'GET', body) {
  return fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...(userId === null ? {} : { Authorization: 'Bearer ' + jwt.sign({ sub: userId }, process.env.JWT_SECRET) }) }, ...(body ? { body: JSON.stringify(body) } : {}) });
}
function seed(overrides = {}) {
  jobs.set(1, { id: 1, state: 'pending', attempts: 0, available: 0, locked: 0 });
  deliveries.set(1, { subscriptionId: 7, revision: 1, expectedRevision: 1, role: 'ADMIN', active: 1, created_at: new Date(), ...subscription, p256dh: subscription.keys.p256dh, auth: subscription.keys.auth,
    payload: JSON.stringify({ type: 'task.completed', adminId: 1, notice: { id: 10, revision: 2, driverName: 'پیک', driverPhone: '09000000000', placeName: 'آریا پارت', completedAt: new Date().toISOString() } }), ...overrides });
}
test('only approved HTTPS push providers and valid P-256 subscription keys are accepted', () => {
  assert.equal(push.validWebSubscription(subscription), true);
  for (const endpoint of ['http://fcm.googleapis.com/test', 'https://127.0.0.1/test', 'https://evil.notify.windows.com.attacker.test/a', 'https://fcm.googleapis.com@localhost/a', 'https://fcm.googleapis.com:444/test', 'https://fcm.googleapis.com/a#fragment', 'https://attacker.test/a', 'https://fcm.googleapis.com./a']) assert.equal(push.validWebPushEndpoint(endpoint), false, endpoint);
  for (const keys of [{}, { ...subscription.keys, auth: 'a' }, { ...subscription.keys, p256dh: Buffer.alloc(65, 4).toString('base64url') }]) assert.equal(push.validWebSubscription({ ...subscription, keys }), false);
  assert.equal(push.validWebPushEndpoint('https://x.notify.windows.com/w/?token=abc'), true);
  assert.equal(push.validWebPushEndpoint('https://web.push.apple.com/token'), true);
});
test('web push routes require active administrator authentication and reveal only a stable public key', async () => {
  assert.equal((await request('/config', null)).status, 401);
  assert.equal((await request('/config', 2)).status, 403);
  assert.equal((await request('/config', 4)).status, 401);
  const results = await Promise.all(Array.from({ length: 5 }, () => request('/config').then(r => r.json())));
  for (const result of results) assert.deepEqual(result.data, { publicKey: storedKeys.publicKey });
  assert.equal(keyGenerations, 1);
});
test('subscriptions use authenticated identity; another administrator cannot remove or test them', async () => {
  assert.equal((await request('/subscription', 1, 'POST', { subscription: { ...subscription, endpoint: 'https://localhost/a' } })).status, 400);
  assert.equal((await request('/subscription', 1, 'POST', { subscription, userId: 3 })).status, 200);
  assert.equal(subscriptions.get(subscription.endpoint).userId, 1);
  assert.equal((await request('/subscription', 3, 'DELETE', { endpoint: subscription.endpoint })).status, 200);
  assert.equal(subscriptions.size, 1);
  assert.equal((await request('/test', 3, 'POST', { endpoint: subscription.endpoint })).status, 409);
  const response = await request('/test', 1, 'POST', { endpoint: subscription.endpoint, userId: 3 });
  assert.deepEqual((await response.json()).data, { queued: true, delaySeconds: 5 });
  assert.equal((await request('/test', 1, 'POST', { endpoint: subscription.endpoint })).status, 429);
  assert.equal((await request('/subscription', 1, 'DELETE', { endpoint: subscription.endpoint })).status, 200);
  assert.equal(subscriptions.size, 0);
});
test('completion outbox snapshots the completed revision inside the caller transaction, including active admins only', async () => {
  const task = { id: 3, revision: 6, driverName: null, driverPhone: '09', placeName: 'مقصد', completedAt: new Date().toISOString() };
  await push.queueWebCompletion({ execute: async (sql, values) => {
    assert.match(sql, /INSERT IGNORE INTO web_push_jobs/);
    assert.match(sql, /u.role = 'ADMIN' AND u.is_active = 1/);
    assert.equal(values[0], '3:6'); assert.deepEqual(JSON.parse(values[1]), task);
    return [{ affectedRows: 2 }];
  } }, task);
});
test('the leased worker sends high-priority encrypted-transport payloads and distinguishes acceptance from delivery', async () => {
  seed(); await push.processWebPushJobs(); await push.processWebPushJobs();
  assert.equal(sent.length, 1); assert.equal(jobs.get(1).state, 'accepted');
  assert.equal(sent[0].payload.notice.placeName, 'آریا پارت');
  assert.equal(sent[0].options.urgency, 'high'); assert.equal(sent[0].options.TTL, 86400);
  assert.equal(sent[0].options.vapidDetails.publicKey, storedKeys.publicKey);
});
test('stale ownership revisions, disabled accounts, non-admins and expired events never leave the server', async () => {
  for (const overrides of [{ revision: 2 }, { active: 0 }, { role: 'DRIVER' }, { created_at: new Date(Date.now() - 86401_000) }]) {
    seed(overrides); await push.processWebPushJobs(); assert.equal(jobs.get(1).state, 'failed');
  }
  assert.equal(sent.length, 0);
});
test('transient errors back off, permanent errors stop, and expired subscriptions are deleted', async () => {
  seed(); failure = { statusCode: 503 }; await push.processWebPushJobs();
  assert.equal(jobs.get(1).state, 'pending'); assert.equal(jobs.get(1).available, 10);
  await push.processWebPushJobs(); assert.equal(sent.length, 1);
  clock = 10; failure = { statusCode: 403 }; await push.processWebPushJobs(); assert.equal(jobs.get(1).state, 'failed');
  seed(); failure = { statusCode: 410 }; await push.processWebPushJobs(); assert.equal(jobs.size, 0);
  seed(); failure = new Error('private upstream details'); await push.processWebPushJobs(); assert.equal(jobs.get(1).error, 'PushNetworkError');
});
test('web-push v4 builds an encrypted standard request with a VAPID authorization signature', async () => {
  const transport = await import('web-push');
  const keys = transport.generateVAPIDKeys();
  const request = transport.generateRequestDetails(subscription, 'completion fixture', { vapidDetails: { subject: 'https://peik.ydsp.ir', ...keys } });
  assert.equal(request.headers['Content-Encoding'], 'aes128gcm');
  assert.match(request.headers.Authorization, /^vapid /);
  assert.ok(Buffer.isBuffer(request.body)); assert.ok(!request.body.includes(Buffer.from('completion fixture')));
});
