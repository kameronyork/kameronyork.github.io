# Movie Draft

Live movie auctions at **https://kameronyork.com/projects/movie-draft/app/**, styled for desktop and phones. The website serves the interface; your computer runs the auction during each event. There is no build step or paid server.

## Host a draft

Keep a local copy of the website repository, including its root `scripts/` folder. On Windows x64, double-click **host/Start.cmd** in this folder. It prepares the bundled tools, opens a free Cloudflare tunnel, verifies the public connection, and prints a website event link.

1. Open that event link yourself and create a lobby.
2. Add/import movies, save the rules, and copy the lobby invite to your players.
3. Keep this computer awake, online, and the launcher window open throughout the draft.
4. Finish the draft and open **Scoring JSON** in the recap. Enter the competition ID, pull-through date, and any missing Box Office Mojo release IDs, then copy the JSON into your scoring file. Press **Ctrl+C** to stop the host and tunnel.

No Node installation, npm install, router configuration, or Cloudflare account is needed to host on Windows. The app's website must be published before its event links will work. Before publishing, use `host\Start.cmd -Direct` to share the temporary tunnel address instead. For local review, use `host\Start.cmd -Local` and open **http://localhost:3000**.

Opening the website without an event link explains that a host invitation is required. The website alone cannot start an auction: GitHub Pages does not run the server or executables. No code edits or new deployment are needed between events.

## Files and publishing

- This folder's HTML, CSS, JavaScript, and `assets/` are the complete frontend, served directly at `/projects/movie-draft/app/`.
- `host/` contains the auction server and project launcher. `tests/` contains the automated checks.
- The website's root `scripts/` contains the reusable runtime setup, tunnel module, and compressed Windows executables with their licenses. The app depends on these files being kept in that location.
- `data/`, `.cache/`, and `node_modules/` are local and Git-ignored. Keep saved event data private. Shared extracted tools are ignored under `scripts/.cache/`.

Push the website repository normally; no new workflow or build is required. After the deployment, open the website event link, join from a phone on cellular data, bid, refresh, and export to confirm the live setup.

## Rules and recovery

The server orders bids, enforces budgets, and settles deadlines. Points are charged once when awarded. Pause stops bidding; cancellation spends nothing. Host adjustments require an enabled setting and a reason.

Import CSV or JSON in Settings or download the app's CSV template. Use `Movie Title` for the title and add an optional `Image URL` or Box Office Mojo `Release` ID (such as `rl1234567890`). JSON also accepts `title`, `imageUrl`, and `imdb_id` keys, title arrays, or an `items` wrapper. Limits: 500 items, 1 MB, HTTPS images.

One host process writes `data/lobbies.json` before acknowledging changes. Back up `data/` with the host stopped; never run two hosts against the same data directory. Keep the original browser session and event link. A restarted tunnel has a new address and needs a new event link and fresh lobby; there is no account recovery or host transfer.

Quick Tunnels are free but temporary, have no uptime guarantee, and allow 200 in-flight requests. The app uses HTTP long polling for small family events. A new hostname can take a minute or two to resolve. Rehearse before the event. See [Cloudflare's Quick Tunnel documentation](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/).

If startup fails, stop another host using port 3000, check connectivity/VPN/DNS, and retry. For a damaged runtime, remove only the website's `scripts/.cache/runtime/` and relaunch. Preserve `data/`.

## Development

From this folder, using Node.js 22+:

```sh
npm ci
npm run check
npm start
```

`npm test` runs the auction, persistence, API, and launcher checks. `npm run test:browser` checks desktop/phone layout, full auction workflows, and the nested website path with a separate API. Browser tests use Microsoft Edge; set `PLAYWRIGHT_CHANNEL=chrome` for Chrome. Test data is temporary; traces/screenshots go under `.cache/test-results/`.

Optional environment variables: `PORT` (3000), `HOST` (local server), `DATA_DIR` (data), `ALLOWED_ORIGINS` (local/API server), and `DRAFT_SITE_URL` (override the website address for internet event links). No `.env` loader is used. Public invites accept HTTPS Quick Tunnel addresses or `draft-api.kameronyork.com`; session credentials remain in browser storage and authorization headers.

On other platforms, install Node and cloudflared, run `npm start`, then `cloudflared tunnel --url http://127.0.0.1:3000` in another terminal. Share the tunnel address or append it as the website's `server` query parameter. Roboto's license is in `assets/`.
