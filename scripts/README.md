# Shared scripts

Existing R and Python scripts maintain the site's pages and data. The following tools can host a local Node project behind a free HTTPS tunnel:

- **windows-runtime.ps1** verifies and expands `runtime-win-x64.zip` into `scripts/.cache/runtime/`, then returns the Node executable's absolute path. Call it from a project's PowerShell launcher with `$node = & "path/to/scripts/windows-runtime.ps1"`, set the project's working directory, then run `& $node 'host/index.js'`. It requires Windows x64 and no installed Node/npm.
- **quick-tunnel.mjs** exports `installTunnel()`, `startInternetServer({ server, executable, port, configDir })`, and `checkPublicAddress(url, { healthPath })`. Pass an unstarted Node HTTP server and a per-project cache directory. It binds to loopback, owns the Cloudflare process, and closes both on failure or `session.stop()`. Await `session.ready` for the public URL and `session.closed` for shutdown. The health endpoint should return JSON `{ "ok": true }`; its default path is `/api/health`.
- **runtime-win-x64.zip** contains unmodified Node 24.22.2, cloudflared 2026.12.2, and their licenses. Runtime setup checks the archive and executable SHA-256 hashes. For an upgrade, replace the archive and update hashes in `windows-runtime.ps1` and `quick-tunnel.mjs` together, then run the consuming project's tests.

Movie Draft's launcher is a working example in `projects/movie-draft/app/host/`. Its test suite covers tunnel startup, failures, timeout, port conflicts, public health checks, and shutdown. Each concurrently hosted project needs a different port. Keep `.cache/`, private app data, and installed dependencies out of Git.
