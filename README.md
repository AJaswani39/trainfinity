# trainFinity v0.10 — MARTA Transit Intelligence

Live MARTA rail/bus tracking, return-journey planning and retained transit analytics for Atlanta. Select a vehicle marker for its reported details; open the Intelligence Dashboard for historical reports.

**Documentation:** [trainFinity Wiki](https://github.com/AJaswani39/trainfinity/wiki) — passenger guides, live map and departures, return-trip planning, transit intelligence, data methodology, system architecture, API reference, testing, performance, and more.

## Run locally

Keep the MARTA API key in the root .env as MARTA_API_KEY. See .env.example for the available settings.

Set CARTO_KEY in .env for the Dark Matter basemap. Vite includes this basemap key in browser tile requests to CARTO. Restart Vite or rebuild after changing it.

- npm run dev starts Vite and the Express proxy together. Open the URL printed by the web process. If another Vite process already uses the default port, this run uses the next available port.
- npm run dev:client and npm run dev:server start each process separately.
- npm run build checks TypeScript and builds the client. npm start serves the built client and API together on port 3001 by default.
- npm run lint runs ESLint.

Vite forwards /api to Express on 127.0.0.1. Set API_PORT in the root .env to change the Express listener and Vite's proxy target. If API_PORT is unset, both processes use PORT or default to 3001. Keep the key under MARTA_API_KEY so that Vite does not expose it as a client environment variable.

## Navigation

The main screen contains the live map, followed directly by a horizontal row of links: **Map**, **Departures**, **Nearby**, **Journey planner**, **Intelligence**, and **Settings**. Other pages use the full content area and keep the same navigation above their content. The row scrolls horizontally on narrow screens.

Each page has a bookmarkable hash URL (for example, `/#/departures`, `/#/nearby`, `/#/planner`, or `/#/settings`), with browser Back/Forward support. Selecting a station or bus stop on the map opens Departures; station, nearby-stop, train-location, and historical-path actions return to the map. Map position, selected station, and preferences survive page navigation. Intelligence retains its shared scope and report controls during the session; inactive reports release their polling subscriptions. Journey watch remains available across pages.

Settings contains map visibility, vehicle animation, bus controls, feed status, and app/backend controls. Development simulator and diagnostics are available there in development builds.

## Rail data

RAIL_POLL_SECONDS controls how often the browser checks /api/rail and defaults to 30 seconds. Manual refresh checks the same endpoint. MARTA_CACHE_TTL_SECONDS defaults to 30 and controls the in-memory cache and failure retry interval for each server process. Concurrent requests share one upstream fetch. An outage preserves the last successful response and its timestamp. The timestamp shows when the proxy last received a valid snapshot, which may differ from when MARTA measured a position.

The source is MARTA's station-arrival feed. Live map uses the real-time flag and plots valid coordinates provided by MARTA. MARTA's public schema does not specify GPS precision, coordinate semantics, or update frequency. When multiple valid rows share a train ID, the app uses the row with the smallest absolute waiting time and keeps the first row on ties. Scheduled arrivals and rows without usable coordinates are omitted.

Vehicle animation animates a train for up to 1.2 seconds after a new coordinate arrives. Hollow markers show interpolation between two reported coordinates. Filled markers show the last reported position. Arrows show the approximate bearing from recent coordinate changes, with MARTA's cardinal direction used when no bearing is available. The app snaps to the latest report on a jump over 2 km, when the feed becomes stale, or when raw mode is selected. Raw mode is the initial setting for users who prefer reduced motion.

The proxy uses the `/mcsmrail/itsmarta/railrealtimearrivals/developerservices/traindata` path on standard HTTPS (port 443). Express returns a JSON 503 when a refresh fails and there is no cached snapshot, and Vite forwards it. Express logs the failure stage and elapsed time without printing the upstream URL, key, or response body.

## Static rail network

Rail network bundles a rail-only cache from the official MARTA static GTFS archive. Run `python scripts/build_rail_cache.py` to refresh it, or pass the path to a downloaded official archive. The cache records its source URL, archive checksum, and static calendar date range. It includes 38 parent stations and 24 trip shapes from the December 12, 2026–April 16, 2027 schedule. Station coordinates come from parent stop records, and serving lines come from scheduled rail trips and stop times. The generator reduces shape vertices with a 3 m tolerance while retaining the original GTFS coordinates for every kept vertex.

Both colors stay visible where Red and Gold or Blue and Green share tracks. Line filters control route geometry and which stations are shown. Live train markers stay visible. A selected train highlights its visible line. Station labels appear from zoom level 14. The static network includes scheduled variants and may differ from current service during disruptions.

Vehicle animation uses a shape only when both reported positions are within 25 m of a shape on the same line, the along-shape distance is plausible for the reported displacement, and alternative matching shapes agree along the traveled segment. Otherwise it uses straight interpolation. The marker still starts and finishes at the reported coordinates, and hollow markers identify all estimated positions.

[MARTA developer resources](https://itsmarta.com/app-developer-resources.aspx)

## Station departures

Select a station to open its Departures board. Rows are grouped by direction and ordered by the next listed time in each group. The board uses Atlanta time, looks ahead two hours, and updates countdowns in the browser. The live feed still uses the shared Express cache and existing poll interval. Closing the board stops its countdown timer.

MARTA publishes predicted arrivals (`NEXT_ARR`) and scheduled arrival rows, with a signed `DELAY` in seconds on some live rows. The feed supplies no predicted departure time or GTFS trip ID. Schedule matches use station, line, direction, destination, and a unique nearby time, adjusted by the reported delay when present. Ambiguous rows stay separate. The board omits arrivals terminating at the selected station and offers map location only for a fresh prediction that agrees with a drawn train's ID, line, direction, and destination.

The same GTFS cache generator also builds the station timetable from `stop_times.txt`, the trip patterns, service calendar, and date exceptions. The browser loads the timetable on first station selection. GTFS times over 24 hours retain their original service day, including across midnight and daylight-saving transitions. Refresh the caches with `python scripts/build_rail_cache.py` when MARTA publishes a later archive.

An elapsed time is removed from the board without assigning a service outcome.

## Intelligence Dashboard

Open **Intelligence Dashboard** in the desktop sidebar or **More** on mobile for nine navigable, expandable sections: Coverage, Prediction accuracy, Connection reliability, Delays, Service alerts, Final service changes, Trends, Archive (service history/storage), and Alert lifecycle.

Supported sections share Rail/Bus, route/line, station/stop, direction and inclusive Atlanta service-date filters. Combined historical aggregation is unavailable. Reliability uses an exact hour; Trends uses a time category and a bounded date window. Coverage and the retained-history rail cancellation summary retain their network-wide scope. Archive/Lifecycle keep endpoint-specific filters and pagination. JSON/CSV report exports use the same validated report handler as the screen.

Closed/inactive sections detach polling; active history reports/diagnostics refresh at most once per minute with backoff. Storage collapse also suspends its subscription. Scope changes are coalesced inside 150 ms, old-scope rows are hidden, and failed same-scope refreshes display stale warnings. Evidence classifications remain separate, including modeled/predicted bus reliability fields.

[Dashboard guide](INTELLIGENCE_DASHBOARD.md) · [Unified transit intelligence](PHASE_9_3_1.md) · [Hardening, measurements and limitations](PHASE_9_3_2.md). The latter records 349 passing source tests, 14 browser checks, successful builds and conditional readiness for Phase 9.3.3. Cold retained queries remain expensive and measured observed connection samples were absent; no confidence or ranking improvement is claimed.

## Service history

History recording starts when the backend starts, even with no browser open. It uses the shared rail refresh and cache. A worker writes SQLite batches, runs schema migrations, and serves indexed queries. Node 22.13 or later provides the built-in SQLite module. The database defaults to `.trainfinity/history.sqlite`. Set `HISTORY_DB_PATH` to change it and `HISTORY_RETENTION_DAYS` to change the 30-day retention window. Retention removes old records and SQLite can reuse those pages for later writes. The displayed disk size includes SQLite's journal files.

Open **Intelligence Dashboard → Archive** for the service timeline, monitoring gaps, and storage counts. Station boards have **Upcoming** and **History** views. Timeline filters apply to CSV and JSON exports, which contain events in recording order with UTC millisecond timestamps. A train popup or a linked historical event opens a path for one recorded run. Map dots show reported coordinates and dashed lines connect nearby samples. The app only writes reported coordinates from the upstream response and skips identical consecutive positions.

Each event identifies its source and whether it was observed or inferred. Withdrawal means an upcoming prediction was missing from two consecutive successful samples. Expiry means its listed time elapsed. Arrival inference requires a matching reported train position near the station and close to the ETA. MARTA does not provide explicit arrival confirmations or a unique trip ID, so the app records no confirmed arrivals. Restarts and failed or missing samples produce visible gaps without replaying missed events.

GTFS schedule events use the published service calendar. Live records use a 3 a.m. Atlanta cutoff where no GTFS association exists, so after-midnight trains are attributed to the preceding service day. Train IDs are separated into runs using line, direction, destination, service date, and observation continuity, including large coordinate jumps. Restart the backend after regenerating the GTFS caches so the history worker loads the new schedule.

Run `npm run test:history` for persistence, migrations, event classification, and service-day regression checks.

### Storage

The History panel's Storage section reports total database, WAL and shared-memory sizes; occupied and free pages; records and oldest/newest timestamps per table; scheduled, predicted and inferred event counts; confirmed cancellations retained; exact-duplicate groups; storage-budget utilization; configured retention; the last successful cleanup; the latest weekly integrity check; and estimated daily growth. Growth is measured from hourly snapshots taken after cleanup, falling back to the retained-data span until two snapshots exist. Cleanup runs at most once an hour per database (the schedule persists across restarts), deletes expired rows in bounded chunks inside the recording transaction, and never removes rail history early to satisfy the bus budget. `HISTORY_STORAGE_BUDGET_MB` counts occupied database pages — the same measure the dashboard uses for utilization. If rail history alone exceeds it, the dashboard says so and bus position writes pause; raising the budget or shortening retention is an operator decision. Before a schema migration, the previous database is copied to `<db>.pre-v<N>.sqlite` beside it (kept once per schema version), and historical data is upgraded in place. WAL files larger than 8 MiB are checkpointed and truncated after commits, at most once every five minutes. Simulated disruption data is rejected at the database boundary, and only vehicle positions from the MARTA feeds are stored: the browser's personal GPS fix is never sent to or persisted by the backend. If the history worker stops unexpectedly, the backend restarts it with backoff (stopping after five failures in a minute); on SIGINT/SIGTERM the server closes HTTP first, then checkpoints and closes the database.

## Service alerts

The backend reads MARTA's official website Train Alerts section and its GTFS-Realtime Alerts and Trip Updates feeds. These public sources require no additional credentials. `MARTA_ALERT_TTL_SECONDS` sets the independent alert refresh interval and cache lifetime, defaulting to 120 seconds. Each source retains its last successful notices with a stale label when it is unavailable.

Only dated trips or explicitly dated website departures with a unique static timetable association can change an individual board row to **CANCELLED** or **SKIPPED STOP**. A fresh prediction that still matches such a row is shown as a possible conflict. Line and station notices remain warnings. The overlay outlines named stations, highlights explicitly named corridors where the published shapes connect them, and marks route-wide notices without changing train visibility.

MARTA's website alert listing supplies text and listing expiration, but may omit a publication timestamp and stable ID. An official article link provides a stable reference when available. Otherwise a text fingerprint identifies the notice and a rewritten notice may appear as a separate record. The listing expiration can precede the service window described in the notice. During live testing, the GTFS alert feed was empty and trip updates had no matches for the bundled rail trip IDs. The website published an upcoming Lindbergh Center service suspension.

The GTFS generator also writes a trip index used by the alert backend and journey planner. Alerts beyond timetable coverage can still display as notices even when trip matching is unavailable. Alert lifecycle events, confirmed cancellations, and possible conflicts use the same Service history database and retention. Absence after two successful samples can withdraw a notice from history without assigning a service outcome. Failed requests do not count toward withdrawal.

### Alert history

Open **Intelligence Dashboard → Alert lifecycle** to browse retained disruption incidents, filter by line, status or observed span, and expand the notice and revision timeline. Countdown updates run in the browser. The panel reads SQLite history once per minute while open and shares the existing upstream alert polling. The observed span runs from the first to last recorded sighting and may include gaps.

`MARTA_ALERT_RENEWAL_WINDOW_SECONDS` sets the maximum gap from a known expiration to a possible renewal. The default is 1800 seconds and the supported range is 1–86400. Matching requires exact normalized notice text and affected scope. Different IDs need matching effective windows to be grouped as duplicates. Renewals require a station or dated trip, nearby effective windows, a unique incident match, and sufficient monitoring coverage. Both links are shown as inferred. Confirmed extensions require later published deadlines for the same identifiable notice. Listing expiry and GTFS Trip Updates tracking windows are identified separately from published service windows.

The existing SQLite migration and retention machinery handles lifecycle revisions, source timestamp fields and monitoring gaps. Recording starts with the first alert sample processed after the upgrade. The timeline timestamps reflect when trainFinity detected an event. Expiration and confirmed feed absence leave service restoration unverified.

### Journey planner

The Plan panel evaluates parked-car, pickup, walking, connecting-bus and bus-only returns. Rail transfers apply the selected minimum buffer during route selection. Cancellation of an alternative does not invalidate a surviving complete itinerary. The timeline shows the latest complete itinerary; supported earlier departures are listed separately. Missing or stale required feed evidence leaves operational status unknown even when a scheduled itinerary exists.

For bus-only returns, search for an origin and final destination bus stop. For rail-to-bus returns, select an origin station and search for the final bus stop; the existing multimodal planner chooses routes and transfers. The optional route selector narrows stop search. Searches cover the operating day rather than the two-hour board window, and bus-only searches exclude rail legs. Walking requests accept an estimated walking duration.

Rail planning preserves published GTFS service dates and 24+ hour calls. Uniquely matched fresh predictions and precise dated cancellation/skipped-stop evidence adjust feasibility; broader notices remain warnings. Transfers use the selected buffer rather than measured station pathways. **Watch this journey** is available for viable evaluations with fresh predictions. Supported earlier-departure rescue options are shown without substituting a different destination. Historical reliability is not automatically supplied to this evaluator.

Only backend-observed official feed evidence enters cancellation history. Legacy client cancellation uploads return HTTP 410; opening a board no longer uploads advisory rows as cancellations. Run `npm run test:return` and `npm run test:bus` for current return/planner regressions.

### Buses

Turn on **Show live buses** to see reported vehicle positions. **Show bus stops** is controlled separately and can be limited to the selected route with **Stops on selected route only**. Search by route number or name, select a route to display its official GTFS shapes, and select a stop from the map or route list to open its departure board. The map clusters vehicles at low zoom and loads bus stop markers only in the visible area from zoom 14 (15 on mobile), with wider, smaller, translucent clusters at lower zoom and individual stops from zoom 17; stop clusters render below rail stations and live vehicles. Vehicle animation interpolates between reported bus positions and stores only original reports. Turning tracking off stops map polling. The multimodal planner can still use bus trip updates.

The public MARTA GTFS-Realtime bus endpoints require no separate registration or rail key. The backend uses the HTTPS protobuf files `vehicle/vehiclepositions.pb`, `tripupdate/tripupdates.pb`, and `alert/alerts.pb` under `https://gtfs-rt.itsmarta.com/TMGTFSRealTimeWebService/`. Vehicle IDs and fleet labels are different fields. Destination names require a static trip match, and live stop times require a matching trip, service date, and stop ID or sequence. Freshness is tracked separately for vehicles, predictions, and alerts. The GTFS alert feed was empty in the sampled response, so the app also reads the official website advisories and reroutes. These notices warn about disruptions. Only explicit, matched trip effects change journey feasibility. Missing vehicles and trip updates leave scheduled service in the plan.

Refresh the bus cache with `python scripts/build_bus_cache.py` or pass the downloaded MARTA archive path. It includes 81 bus routes and 6,896 stops, with service calendar dates matching the rail cache. The compact bus timetable stays on the backend. `MARTA_BUS_TTL_SECONDS` defaults to 30 seconds. Map and journey queries use separate workers, and the bus and rail integrations share overlapping upstream downloads.
When history storage is enabled, live bus vehicle positions and matched trip-update evidence are retained under `.trainfinity/history.sqlite.bus.sqlite`, independently of rail collection; `/api/history/stats` exposes the retained bus position count.

Connecting-bus and bus-only requests in **Journey planner** use the existing rail/bus multimodal search internally. The planner calculates the fastest complete itinerary per viable first departure, including bus-to-bus journeys and transfers between modes. Transfers may use neighboring stops within 300 meters. Walking estimates use straight-line separation with a 1.3× distance factor at 4.5 km/h, rounded up, plus the selected transfer buffer. The GTFS archive supplies no pedestrian pathways or station-specific walking times. Confirm crossings and access on the ground. A delayed bus adds boarding time only when the specific boarding call has an explicit departure prediction. Connections never assume another vehicle will wait.

Bus observations follow `HISTORY_RETENTION_DAYS` in the same SQLite history. Before storing new bus positions, `HISTORY_STORAGE_BUDGET_MB` limits occupied database pages and trims the oldest bus observations first. The default is 128 MiB. It preserves rail history and does not cap the physical database or WAL file size. If existing rail data occupies the budget, bus writes pause until space becomes available.

Run `npm run test:alerts` for source parsing, cancellation matching, conflicting predictions, and outage regression checks.

### Responsive layout

At widths up to 1024 px, the map fills the space between the header and the bottom navigation. **Departures** opens the selected rail or bus stop and offers a station picker when markers overlap. **Plan** opens Journey planner, and **More** contains feeds, alerts, history, and map controls. Tap or swipe the sheet handle to change its height. Scroll inside the sheet to reach the rest of the panel. **Map** returns to the full map. Above 1024 px the existing sidebar layout is used.

Rotating the viewport keeps the current map view and panel selections. Line filters, route choices, Vehicle animation settings and planner selections are saved in the browser. Raw vehicle positions are the initial motion preference on reduced-motion or data-saving devices and on touch devices reporting four or fewer logical CPU cores. Vehicle animation still lets the user choose smooth movement.

### Offline installation

Build the app with `npm run build` and serve it with the existing Express backend using `npm start`. For local testing, open the application on `http://localhost:3001` (or your configured API port). localhost and loopback are trusted by browsers for service worker testing. To install on another device, serve the same origin and its `/api` routes over HTTPS with a certificate the device trusts. An ordinary HTTP LAN address is insufficient for service workers. Vite development mode does not register the production worker.

Use **Install trainFinity** in the app installation panel when the browser offers it. On **iPhone or iPad**, open the HTTPS URL in Safari, choose **Share → Add to Home Screen**, enable **Open as Web App** if offered, and tap **Add**. On **Android**, open the URL in Chrome and use the menu's **Install app** or **Add to Home screen** option. The first online visit lets the service worker prepare the offline shell. The **Update available** button activates a downloaded release and reloads when you choose it.

Offline startup includes the layout, rail map geometry, rail schedules and planner trip data, and the static bus catalog. The worker precaches a fixed same-origin build manifest with a 10 MiB budget per release and cleans old assets on activation. Live feeds, history, bus geometry and boards, multimodal calculations, and third-party map tiles use the network. Vehicle positions already shown in an open tab are marked stale during a disconnection. Live positions are absent after a cold offline launch. Preferences remain in browser storage.

### Mobile app for Android

Install Node.js 22+, Android Studio, JDK 21 and Android SDK Platform 36. Configure `ANDROID_HOME` (or Android Studio's SDK path) and use JDK 21 for Gradle. Use an emulator or device with a current Android System WebView. Then run:

```sh
npm ci
npm run mobile:sync
npm run mobile:open
```

Select your emulator or USB-debugging device in Android Studio and click **Run**. For a command-line debug APK, run `npm run mobile:apk`. Gradle writes it to `android/app/build/outputs/apk/debug/app-debug.apk`. The native build uses `dist-mobile`; `npm run build` still produces the browser PWA in `dist`.

Run the existing Express backend and expose its `/api` routes through an HTTPS origin your Android device can reach and trust. In the app, open **More → Android backend**, enter that origin, and choose **Save backend**. For a build-time default, set the public environment variable `TRAINFINITY_ANDROID_BACKEND_URL` before building. Both settings accept an HTTPS origin without a path or credentials. An HTTP localhost or emulator LAN address is insufficient. Keep the MARTA credential in the Express environment. The backend allows cross-origin API reads from the app's fixed WebView origin, `https://app.trainfinity.local`. Native assets ship in the APK and the native build does not register a service worker.

For a device check, configure the backend and verify **Backend connected**, open a station or bus board, and pan and zoom the map. Back closes the open sheet, popup, or train path before using WebView history or minimizing the app. Send the app to the background and reopen it to check that polls resume, then force-stop and relaunch to check that preferences and the backend URL persist. The server continues recording history independently of the app.

## Backend connection on a private Tailscale network

Express listens on `127.0.0.1` by default. Only processes on the Windows host can connect directly. Tailscale Serve can proxy the service over private HTTPS and enforce your tailnet access policy. The Android app uses its existing WebView CORS origin, and the browser/PWA use same-origin requests.

1. Install [Tailscale for Windows](https://tailscale.com/download/windows) on the backend PC and [Tailscale for Android](https://tailscale.com/download/android) on your phone. Sign in to the same tailnet on both devices. Start the VPN on Android and approve the VPN prompt. Approve the devices in the admin console if your tailnet requires device approval.
2. Enable MagicDNS and HTTPS certificates for the tailnet. Before serving trainFinity, limit access to TCP port 443 on the Windows host. In a shared tailnet, use a [Tailscale grant](https://tailscale.com/docs/features/access-control/grants) from the phone's Tailscale IP to the Windows PC's Tailscale IP. Review any broad grants or legacy ACLs that already allow access, as rules are additive. This example uses placeholder Tailscale IPs from the Machines page:

   ```jsonc
   {
     "grants": [
       { "src": ["100.64.0.10"], "dst": ["100.64.0.20"], "ip": ["tcp:443"] }
     ]
   }
   ```

   Merge the grant into your current policy. For devices using Tailscale IPv6, add the phone address to `src` and the PC address to `dst`. Keep rules for unrelated services and remove or narrow broader rules that grant access to this host on port 443. Express CORS controls browser reads. The tailnet policy controls device access.
3. On Windows, build and start Express from the project directory:

   ```powershell
   npm run build
   npm start
   ```

   Keep this terminal open. Keep `MARTA_API_KEY` in the server's root `.env`. Leave the PC awake while using the app remotely.
4. In an **Administrator** PowerShell window, run the following. Replace `3001` with the port printed by Express if you configured a different one.

   ```powershell
   tailscale serve --bg http://127.0.0.1:3001
   tailscale serve status
   ```

   Use the `https://<pc>.<tailnet>.ts.net` origin printed by Serve. Leave router port forwarding off and use Serve for private access. You can remove this Serve listener with `tailscale serve --https=443 off`.
5. On Android, open **More → Backend connection**, enter the HTTPS origin, tap **Save backend**, then **Test connection**. The timing is the app's round trip to Express. You can also open the same origin in Android Chrome to use the browser or install the PWA. Check mobile access on cellular with Wi-Fi off and Tailscale still connected. Check that a device excluded by policy cannot reach the service.
6. To check recovery, stop Express while the app is open and look for **Backend unreachable**. Start Express again and confirm that backend status recovers and transit data refreshes automatically. The app retries after 2, 4, 8, 16 and 32 seconds, then at most once a minute until it reconnects. Testing manually or changing networks can trigger an immediate check.

`GET /api/health` returns an empty HTTP 204 with `Cache-Control: no-store`. It checks Express reachability without calling MARTA or opening a database query. **Backend reachable** can appear while a MARTA feed is down. Android keeps packaged static rail schedules available when offline. A PWA includes those schedules once its service worker has finished installation. Backend-only bus boards and multimodal calculations still require a backend connection.

Tailscale handles certificate issuance and verification uses the device's normal trust store. The HTTPS machine name is recorded in public certificate transparency logs even though the service stays private. [Tailscale Serve](https://tailscale.com/docs/features/tailscale-serve) · [Tailscale HTTPS certificates](https://tailscale.com/docs/how-to/set-up-https-certificates)

## Your location

Select the map location button to show your position and its reported accuracy circle, or open **Nearby stops** in More or Departures to find the nearest rail stations and bus stops within 250 m, 500 m, 1 km, or 2 km. Distances are straight-line (Haversine) distances calculated locally, sorted nearest first and grouped by mode with serving rail lines or bus routes; results refresh when your location moves at least 50 m (or its accuracy changes by at least 50 m). Select **Center on map** to center the map on a result or **Departures** to open its board — centering does not enable bus stop markers. **Walkfinity** estimates the walk to each nearby stop from the straight-line distance using your preferred pace (Relaxed 3 km/h, Normal 4.5 km/h, or Brisk 5.5 km/h, persisted), a distance adjustment factor (default 1.3×), your location accuracy, and a boarding safety buffer shared with the multimodal planner. Each result shows the estimated walking distance, duration, and arrival time at the stop; rail stations are also classified against upcoming departures (live feed reconciled with the static schedule, labelled “not live-verified” when the feed is stale or unavailable) as Likely reachable, Tight, or Unlikely to reach. Bus stops show Unverified in the panel to avoid polling every nearby stop, but opening a bus stop’s board adds the same reachability classification to each listed departure using that stop’s walk estimate (Unverified while the board data is stale). These are estimates, not pedestrian navigation, and never guarantee that a departure can be caught. Location requests start when you ask for them. Enable **Follow my location** for continuous updates while trainFinity is in the foreground. The browser and PWA need a secure origin (HTTPS or localhost). On Android, allow location while using the app. Approximate permission works, but can make close departures difficult to evaluate.

Nearby stops can center the map or open a departure board. The current Plan form uses the explicit stations/stops you select and a user-entered walking duration for walking requests; it has no **Use my location as origin** control. Nearby/board walking estimates do not imply that every return-planner mode automatically uses the current GPS fix. The wheelchair filter reflects published stop metadata, not verified pedestrian access.

Location is kept in memory and expires after two minutes without a fresh fix. The app never sends coordinates to the backend or stores location history. Multimodal requests send the boarding stop and destination you select. Once a position is displayed, external map tiles are paused for that session so recentering cannot reveal your location through tile requests. Rail geometry and cached static rail schedules remain available. Bus departures and multimodal routing require the backend.

To test on Android, install the updated APK, clear the app's location permission in Android Settings, and verify the app opens without a prompt. Request a location from the map, try both Deny and Allow, check the accuracy circle, and switch to another app with Follow enabled. After returning, compare nearby stops and try a Journey planner journey at a departure close enough for the walking estimate to affect feasibility.

## Source organization

- `src/journeys/`: return planning, itinerary evaluation, watch/rescue logic, and their tests.
- `src/history/`: intelligence/history dashboards, report state, and shared report UI components.
- `src/railSchedule.ts`: shared, retryable rail schedule and journey-index loading for frontend panels.
- `server/`: feed ingestion, routing workers, and history persistence; worker boundaries remain unchanged.

## Journey watching and saved planner selections

The Journey planner saves endpoint IDs, journey type, route-search filter, walking estimate and transfer buffer in browser preferences. These are planning inputs; saved feasibility and live predictions are never restored as current evidence. Coordinates are not added to the saved form.

Choose **Watch this journey** on a supported itinerary to keep monitoring it while the planner is closed. Prediction updates preserve the selected trip identities and boarding/alighting stops. If that itinerary becomes unavailable or its boarding window passes, the watch does not assume the passenger boarded or silently replace the trip. Supported alternatives for the same requested destination are offered for explicit selection. Missing or stale evidence leaves the watch unverified and disables stale alternatives. **Stop watching** removes the watch's network subscriptions.

Closed report sections and panels hidden by mobile navigation suspend their network subscriptions. The Intelligence Dashboard loads only after its first opening; closing it preserves the mounted filter state while polling is suspended. Shared base feed polling and active journey watches remain independent of panel visibility.

The parser is pinned to parse5 8.1.1. `package.json` declares `workbox-build` as `^7.4.1`, with scoped glob 15.0.18/minimatch 11.0.30 overrides to avoid the affected transitive versions. Validate changes to these overrides with both `npm run build` and `npm run mobile:build`, in addition to `npm audit`.
