# Delivery panel

React administration panel built with Vite and Tailwind CSS v4.

```sh
npm ci
npm run dev
npm run build
```

Set `VITE_API_URL` in `.env.local` to the backend URL.

## Styling and components

- Use Tailwind utilities in React components. Keep complete class names in source so Tailwind can discover conditional styles during builds.
- `components/ui` contains shared buttons, form controls, modal layout, avatars, and statistic cards. These components accept native element props where applicable.
- `MapMarkers.tsx` renders reusable React marker markup for Leaflet. React escapes marker names, and marker colors use a fixed set of Tailwind classes.
- `styles.css` contains the Tailwind imports, Peyda font registrations, animation definition, and minimal global defaults. Leaflet's vendor stylesheet is imported into the components layer so utilities can override its defaults.
- Preflight is intentionally omitted to preserve the existing browser defaults and map appearance. Responsive layouts retain the original inclusive 980px and 640px boundaries.
- Semantic class names such as `selected`, `active`, and `modal` serve as scoped selector hooks; their styling is defined by Tailwind utilities.

Deployment and automatic backed-up migrations are documented in [`ops/peik-deploy/README.md`](../ops/peik-deploy/README.md).

## Courier route history

Click a courier on the map or in the list to open the history panel above the map. It shows up to ten latest days containing location records, including days older than ten calendar days when there are gaps. Dates use the Persian calendar and Tehran time.

The map initially shows the rolling last 24 hours. Selecting a day immediately
shows that complete Tehran day. Drag either circular handle to resize the start
or end, keeping a minimum one-minute interval. Drag the line anywhere away from
the handles to move the entire selected interval without changing its duration;
the pair stops at 00:00/24:00. Pressing the line does not jump an endpoint, and
moving back from a boundary uses the gesture's original range to avoid drift.
Pointer capture keeps mouse/touch drags working outside the track. Range changes
preview locally; releasing commits once for the map camera. A day change or
loading/error transition cancels the gesture. Each day is fetched once, and
“۲۴ ساعت گذشته” restores the rolling default.

Both handles retain native keyboard/accessibility controls. Focusing the track
itself moves the entire range with arrow keys (one minute, or ten with Shift),
Page Up/Down (one hour), and Home/End (day boundaries). Keyboard edits settle
after release. The existing route simplification and chronological light-to-dark
blue colors are retained.

Deploy the matching backend endpoints. The history feature uses the existing database schema and requires no new migration. For large location histories, review the [optional index maintenance procedure](../delivery-backend/maintenance/README.md). Timeline layout and native range-input styles are scoped in `styles.css`.

Regression checks (Node.js 22.18+):

```sh
node --test tests/historyTime.test.mjs
```

Optional mouse/touch browser regression (after installing Playwright and its
Chromium as described below): `node tests/historyRange.browser.mjs`. It renders
the real timeline/CSS with local fixture data and checks range movement,
boundaries, resizing, keyboard gestures, release-only commits and cleanup on
day changes/loading/capture loss. It makes no authenticated API requests.
`CHROME_PATH` selects an installed Chrome when needed.

Backend routing and authorization checks use an isolated database stub. From `delivery-backend`, run `npm run build` followed by `node --test tests/location-history.test.cjs`.

## Account management map and navigation

Account management uses the shared `LiveMap` beside a compact, scrollable account table. The map includes every available courier position, regardless of the table's search, and omits saved places and administrator positions. Administrators remain manageable in the table; accounts without a recorded position have an explicit empty-location label. The layout stacks the map above the table on narrower screens.

All maps provide zoom controls up to level 22, with native map tiles through level 19 and overzoom above that. Selecting a courier or saved place animates the camera and raises that marker above overlapping pins. Normal courier selection focuses the pin immediately, while an explicit history action frames the route. Time-range changes preview the route immediately and frame the selected interval after the gesture finishes. Page scrolling and map movement respect reduced-motion preferences. Switching pages resets focus requests so each map can initially show its full set of positions.

Coordinate numbers are omitted from map popups, saved-place details, and the place form. Place creation retains the selected map coordinates internally. Shared navigation lives in `LiveMap` and `utils/mapMotion`; the compact account UI is in `UserManagementPanel`, with scoped layout styles in `styles.css`.

When checking map changes in a browser, cover overlapping courier selection, zooming to 22, account search without hiding couriers, account actions, saved-place creation, switching all three map views, mobile page overflow, reduced motion, and the existing history/date slider.

## Assignments and tasks

Clicking a saved-place pin opens courier checkboxes; clicking a courier pin opens
saved-place checkboxes. Both update the same server-side pair and show pending
writes/errors without creating duplicate tasks. The Tasks page lists pending
and completed assignments, supports completion/cancellation, and can focus the
saved place on the live map. Cancelled tasks are hidden; completed pairs can be
assigned again from a pin selector.

Pin clicks stop an existing camera animation and open their popup in place.
Sidebar selections still move the camera. Marker icons and position tuples are
memoized, preventing popup writes and task refreshes from replacing marker DOM.
Popup auto-pan is independent of camera focus and only keeps the box in view.
Saved places now use a building marker distinct from courier pins.

The Vite build includes both `index.html` and `driver-map.html`. Publish the
entire `dist` output so the native app can load its dedicated map entry point.
The task map page has no task API access or token; it accepts coordinate/name
data from the authenticated app, validates it, and inserts names as text.
Tasks require the real database migration documented in
[`TASKS.md`](../delivery-backend/TASKS.md); build output alone cannot persist them.

The panel can be published ahead of the task service. A 404 or 503 from the task
API shows a Persian availability message and disables assignment writes while
keeping the map and account/place management usable. The task list does not
present an unavailable service as an empty result. Periodic refresh and the
retry action enable assignments once the service is ready. Publish both HTML
entry points and all assets; no schema change is needed for this panel release.

Current task controls require confirmation before assignment/cancellation and
keep completion available only in the courier app. Cards show exact Tehran
assignment/completion timestamps and elapsed time. The notification inbox works
across panel views. Desktop notifications need browser permission.

To enable audible completion alerts, click **فعال‌سازی اعلان و صدا** once and
allow browser notifications. The inbox offers a local test chime/desktop alert
and a sound toggle saved per administrator and synchronized between panel tabs.
Browser audio is unlocked from a user gesture; a page reload re-arms it on the
next click or key press. A completion plays a short local Web Audio chime, shows
the courier/destination in a desktop notification, and marks a hidden tab title.
Clicking the system notification focuses the corresponding completed task.
Desktop notifications request persistence until dismissed where supported.

Completions are deduplicated by task/revision; IndexedDB transactions coordinate
sound and desktop delivery independently between tabs. A Web Locks/storage
fallback is used when IndexedDB is unavailable. Historical completed tasks do not
alert on initial load. Denied system permission does not block the sound/inbox.
Connected panels reconcile every 20 seconds and disconnected panels every five
seconds, including in background tabs. Socket events refresh immediately and
slow reads are coalesced rather than repeatedly aborted. The legacy production
backend's `tasks:changed` event is supported without a database migration.
Without background push enabled, the tab must remain open. Browser/OS mute or
Do Not Disturb can suppress audible or system alerts.

### Notifications with every panel tab closed

The same activation button now subscribes this browser for Web Push. Once the
inbox says **اعلان با تب بسته فعال است**, the administrator can close all panel
tabs. Completion is queued transactionally on the server and delivered to
`/web-push-sw.js`; no page polling, page cache, JWT in the worker, Firebase web
project or native APK update is needed. Publish the entire Vite output, including
that root-level JavaScript file. HTTPS (or localhost in development) is required.

**آزمایش اعلان** queues an authenticated server-side test after five seconds so
the tab can be closed first. Queued/accepted status does not establish physical
receipt. The worker and open tabs share the task/revision delivery ledger;
background mode uses the OS notification sound rather than a second page chime.
Clicking a notification opens its task, with login first if the session expired.
If the pair has since been assigned again, its current task is shown.

The opt-in persists per browser profile, for one administrator at a time.
Explicit logout, the background-disable button, or an authenticated account
switch clears local ownership and unsubscribes; already queued messages for the
old owner are suppressed. Closing a tab preserves the subscription. Chrome/
Firefox/Edge must be able to run their background push service; a fully stopped
browser, sleeping/offline computer or blocked OS notifications can delay or
prevent display. Sound/persistence are controlled by the OS.

Migration `005_create_admin_web_push.sql` creates subscriptions, a bounded-retention
outbox and the server's stable VAPID key pair. The private key is generated once,
stored only in the backend database and must be included in protected database
backups; it is never returned to the browser or committed. Preserve it across
deployments. Deleting/rotating it requires browsers to subscribe again. See
[`WEB_PUSH.md`](../delivery-backend/WEB_PUSH.md) for operations and checks.

The browser regression uses real Web Audio and IndexedDB with mocked desktop
notifications/API data, so it never reads or modifies live task records. To run
it optionally from `delivery-panel` (Playwright is not a production dependency):

```sh
npm install --no-save --package-lock=false playwright
npx playwright install chromium
npm run build
node tests/notifications.browser.mjs
```

`CHROME_PATH` can select an installed Chrome instead. The check covers hidden
tabs, concurrent deliveries, duplicate events, denied permissions, mute/reload,
notification navigation, disconnected polling and 6.5-second responses.
`node tests/web-push.browser.mjs` additionally tests a real Service Worker,
IndexedDB ownership, duplicate push/socket events, all panel tabs closed, mute,
task navigation, disable and logout. External provider subscription is mocked;
the native showNotification call is exercised, while physical OS presentation
and user-gesture window opening require a manual check.

`/api/tasks/capabilities` advertises instruction support. While an older backend
is deployed, its 404 response disables the description field, keeping blank
assignment/cancellation available without silently dropping written instructions.
After the backend upgrade, the next refresh enables the field automatically.
The backend release selection is controlled by `.github/peik-release.json`;
`backendRef: null` deploys the current backend with the panel.

Assignment popups close on a pointer press anywhere outside their content,
including outside the map. Controls inside the popup remain interactive; the
document listener exists only while a popup is open and is removed on map
unmount. Timeline range edits preview only the route while a pointer or held key
is active. Pointer release commits once; keyboard and accessibility changes
settle for 250 ms. The camera uses a snapshot of the committed interval, so
deferred previews and live updates cannot restart its animation. Compact ranges
zoom in up to level 18; wider ranges zoom out to fit. Empty ranges keep the view,
and an already matching view does not animate again. Marker elements/icons remain
stable. Explicit history requests and sidebar navigation retain their focus.
