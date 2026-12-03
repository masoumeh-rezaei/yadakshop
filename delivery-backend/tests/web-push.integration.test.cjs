const { test } = require('node:test');
const assert = require('node:assert/strict');
const mysql = require('mysql2/promise');
const { readFile } = require('node:fs/promises');
const { resolve } = require('node:path');
const { createECDH, randomBytes } = require('node:crypto');

test('real database: web-push migration, transactional snapshot, ownership transfer, leases and cascade cleanup', {
  skip: !process.env.MIGRATION_TEST_DB_HOST,
}, async () => {
  const credentials = { host: process.env.MIGRATION_TEST_DB_HOST, user: 'root', password: process.env.MIGRATION_TEST_DB_PASSWORD || '', multipleStatements: true };
  const admin = await mysql.createConnection(credentials);
  const name = 'peik_webpush_test_' + process.pid;
  let database;
  let configuredPool;
  try {
    await admin.query(`CREATE DATABASE ${name} CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);
    database = mysql.createPool({ ...credentials, database: name });
    await database.query("CREATE TABLE users (id INT UNSIGNED PRIMARY KEY, role VARCHAR(10), is_active TINYINT NOT NULL) ENGINE=InnoDB");
    const migration = await readFile(resolve(__dirname, '../migrations/005_create_admin_web_push.sql'), 'utf8');
    const ddl = await database.getConnection();
    try { await ddl.query(migration); await ddl.query(migration); } finally { ddl.release(); }
    await database.query("INSERT INTO users VALUES (1,'ADMIN',1),(2,'DRIVER',1),(3,'ADMIN',0),(4,'ADMIN',1)");
    Object.assign(process.env, { DB_HOST: 'unused-test-host', DB_USER: 'test', DB_NAME: 'test', JWT_SECRET: 'web-push-integration-secret-at-least-thirty-two-characters' });
    configuredPool = require('../dist/config/database.js').default;
    for (const method of ['query', 'execute', 'getConnection']) configuredPool[method] = database[method].bind(database);
    const push = require('../dist/services/web-push.service.js');
    const curve = createECDH('prime256v1'); curve.generateKeys();
    const keys = { p256dh: curve.getPublicKey().toString('base64url'), auth: randomBytes(16).toString('base64url') };
    const first = { endpoint: 'https://fcm.googleapis.com/fcm/send/real-db-a', keys };
    const second = { endpoint: 'https://fcm.googleapis.com/fcm/send/real-db-b', keys };
    await push.registerWebSubscription(1, first);
    await push.registerWebSubscription(4, second);
    await push.registerWebSubscription(4, second);
    assert.equal((await database.query('SELECT COUNT(*) AS count FROM web_push_keys'))[0][0].count, 1);
    assert.equal((await database.query('SELECT MAX(revision) AS revision FROM web_push_subscriptions'))[0][0].revision, 1);
    const task = { id: 20, revision: 2, driverName: 'پیک آزمایش', driverPhone: '09000000002', placeName: 'آریا پارت', completedAt: new Date().toISOString() };
    const transaction = await database.getConnection();
    try {
      await transaction.beginTransaction(); await push.queueWebCompletion(transaction, task); await transaction.rollback();
      assert.equal((await database.query('SELECT COUNT(*) AS count FROM web_push_jobs'))[0][0].count, 0);
      await transaction.beginTransaction(); await push.queueWebCompletion(transaction, task); await push.queueWebCompletion(transaction, task); await transaction.commit();
    } finally { transaction.release(); }
    const jobs = (await database.query('SELECT payload FROM web_push_jobs ORDER BY id'))[0];
    assert.equal(jobs.length, 2);
    const payload = typeof jobs[0].payload === 'string' ? JSON.parse(jobs[0].payload) : jobs[0].payload;
    assert.equal(payload.adminId, 1); assert.deepEqual(payload.notice, task);
    // Reusing a browser under a different account invalidates its old queued jobs.
    await push.registerWebSubscription(4, first);
    const sent = [];
    push.webPushTransport.send = async (target, body) => { sent.push({ target, payload: JSON.parse(body) }); return { statusCode: 201 }; };
    await Promise.all([push.processWebPushJobs(), push.processWebPushJobs()]);
    assert.equal(sent.length, 1); assert.equal(sent[0].target.endpoint, second.endpoint);
    const states = (await database.query('SELECT state FROM web_push_jobs ORDER BY id'))[0].map(row => row.state);
    assert.deepEqual(states, ['failed', 'accepted']);
    await push.queueWebCompletion(database, { ...task, revision: 4 });
    await Promise.all([push.processWebPushJobs(), push.processWebPushJobs()]);
    assert.equal(sent.length, 3);
    assert.ok(sent.slice(1).every(item => item.payload.adminId === 4 && item.payload.notice.revision === 4));
    await push.unregisterWebSubscription(1, first.endpoint);
    assert.equal((await database.query('SELECT COUNT(*) AS count FROM web_push_subscriptions'))[0][0].count, 2);
    await database.query('DELETE FROM users WHERE id = 4');
    assert.equal((await database.query('SELECT COUNT(*) AS count FROM web_push_jobs'))[0][0].count, 0);
    assert.equal((await database.query('SELECT COUNT(*) AS count FROM web_push_subscriptions'))[0][0].count, 0);
    // Existing installations can use a signed users.id; the FK must match that too.
    await database.query('DROP TABLE web_push_jobs, web_push_subscriptions; ALTER TABLE users MODIFY id INT NOT NULL');
    const signed = await database.getConnection();
    try { await signed.query(migration); } finally { signed.release(); }
    assert.match((await database.query("SELECT column_type AS type FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='web_push_subscriptions' AND column_name='user_id'"))[0][0].type, /^int(?:\(11\))?$/);
  } finally {
    if (database) await database.end();
    if (configuredPool) await configuredPool.end();
    await admin.query(`DROP DATABASE IF EXISTS ${name}`); await admin.end();
  }
});
