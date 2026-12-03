# Administrator Web Push

Requires Node 22+, HTTPS, migration 005, and a browser allowing Push API and system
notifications. It uses standard encrypted Web Push/VAPID through `web-push`,
independently of the courier app's Expo/FCM credentials.

## Delivery

`GET /api/web-push/config` returns only the stable public VAPID key. On the first
call a key pair is generated and atomically persisted in `web_push_keys`; concurrent
processes select the same winning row. Keep this table in protected backups.
The private key must never be logged, returned, copied into frontend variables,
or placed in Git. No additional production environment variable is required.

All routes require an active ADMIN. POST/DELETE `/subscription` bind/remove the
subscription using authenticated identity. Only standard HTTPS push-service
hosts and valid P-256/auth keys are accepted. Transferring an endpoint increments
its ownership revision. POST `/test` can enqueue only the caller's own browser,
is throttled and waits five seconds. It reports queued status, not delivery.

Completing a pending task inserts one immutable snapshot per active administrator
subscription inside the completion transaction. A rollback saves neither change.
Idempotent completion retries insert no new event. Uniqueness is scoped to the
subscription and task/revision. Network I/O starts after commit.

The worker claims up to ten jobs with a 90-second lease, sends at most five in
parallel with a ten-second request timeout, and verifies active role/ownership
before sending. Completion wakes it immediately; a five-second timer recovers
missed wakeups and due retries. Temporary transport/429/5xx errors back off, up
to eight attempts. Expired events are skipped after 24 hours; 404/410 removes
the dead subscription. Push-service acceptance is recorded as `accepted`, never
described as confirmed OS delivery. Maintenance removes up to 1000 jobs older
than seven days per hour, using a creation-time index.

The notification-only Service Worker has no fetch/cache handler. It validates
owner and payload and uses the same atomic IndexedDB ledger as open tabs to
suppress repeated alerts. Logout and account changes clear local ownership.
Click targets are constructed from a positive task ID at the panel's own origin.
Push messages carry no access tokens. Receiving a push does not authorize an API
request; the ordinary login still protects the task view.

## Deployment and verification

The existing deployment applies 005 after its verified database backup and before
health checks/activation. Health requires all three tables. Publish `/web-push-sw.js`
as JavaScript at the panel root, not as the SPA index, and retain the same VAPID
keys on later releases. For local development run `npm run migrate` once.

From `delivery-backend`, build and run `node --test tests/*.test.cjs`. Set the
existing `MIGRATION_TEST_DB_HOST` and `MIGRATION_TEST_DB_PASSWORD` CI variables to
run isolated MySQL/MariaDB migration, transaction, lease and ownership tests.
They create and drop only dedicated `peik_*_test_<pid>` databases. Frontend
browser checks are documented in the panel README.

For a manual end-to-end check: allow notifications from the panel's bell menu,
wait for the background-enabled status, click the test, then close every panel
tab. Check an actual system notification and click it to reach the task/login.
Then complete a real courier task and check courier/destination and sound.
Verify browser background execution and OS notifications/Do Not Disturb if the
server accepts jobs but the device does not display them. Browser shutdown,
sleep/offline state and OS policy prevent an unconditional delivery guarantee.
