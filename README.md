# trainFinity v0.1 — Mapfinity

Mapfinity displays MARTA rail coordinates on an interactive map of Atlanta. Select a marker to see the train ID, direction, and destination.

## Run locally

Keep the MARTA API key in the root .env as MARTA_API_KEY. See .env.example for the available settings.

Set CARTO_KEY in .env for the Dark Matter basemap. Vite includes this basemap key in browser tile requests to CARTO. Restart Vite or rebuild after changing it.

- npm run dev starts Vite and the Express proxy together. Open the URL printed by Vite.
- npm run dev:client and npm run dev:server start each process separately.
- npm run build checks TypeScript and builds the client. npm start serves the built client and API together on port 3001 by default.
- npm run lint runs ESLint.

Vite forwards /api to Express. Set API_PORT in the root .env to change the Express port and the Vite proxy target. Keep the key under MARTA_API_KEY so that Vite does not expose it as a client environment variable.

## Rail data

The browser checks /api/rail every 30 seconds and also supports manual refresh. MARTA_CACHE_TTL_SECONDS defaults to 30 and controls the in-memory cache and failure retry interval for each server process. Concurrent requests share a single upstream fetch. An outage preserves the last successful response and its timestamp for as long as the server keeps running. The timestamp shows when the proxy last received a valid snapshot, which may differ from when MARTA measured a position.

The source is MARTA's station-arrival feed. Mapfinity uses the real-time flag and plots valid coordinates provided by MARTA without interpolation. MARTA's public schema does not specify GPS precision, coordinate semantics, or update frequency. When multiple valid rows share a train ID, the app uses the row with the smallest absolute waiting time and keeps the first row on ties. Scheduled arrivals and rows without usable coordinates are omitted.

The documented endpoint timed out from the development environment. The parser follows MARTA's published response example, and success paths were exercised with isolated fixtures. The running app requires a reachable MARTA feed and a valid key to show trains.

[MARTA developer resources](https://dev.itsmarta.com/app-developer-resources.aspx)
