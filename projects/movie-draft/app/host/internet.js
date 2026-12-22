import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createDraftServer } from './http.js';
import { website, websiteOrigins, inviteLink } from '../connection.js';
import { installTunnel, startInternetServer, checkPublicAddress } from '../../../../scripts/quick-tunnel.mjs';
export { checkPublicAddress } from '../../../../scripts/quick-tunnel.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

export function startInternetDraft({ dataDir = resolve(root, 'data'), allowedOrigins = websiteOrigins, ...options } = {}) {
  const { server } = createDraftServer({ dataDir, allowedOrigins });
  return startInternetServer({ server, configDir: resolve(root, '.cache'), ...options });
}

async function main() {
  if (Number(process.versions.node.split('.')[0]) < 22) throw new Error('Movie Draft requires Node.js 22 or newer.');
  const abort = new AbortController();
  let session;
  const stop = () => { abort.abort(); void session?.stop(); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  try {
    const executable = await installTunnel({ signal: abort.signal });
    if (abort.signal.aborted) return;
    if (process.argv.includes('--install-only')) { console.log('Internet hosting is ready. Run host/Start.cmd.'); return; }
    const siteUrl = process.argv.includes('--direct') ? null : (process.env.DRAFT_SITE_URL || website);
    const allowedOrigins = [...websiteOrigins, ...(siteUrl ? [new URL(siteUrl).origin] : [])];
    console.log('\nStarting Movie Draft and its free internet tunnel. Please wait for the share link...');
    session = await startInternetDraft({ executable, port: Number(process.env.PORT || 3000), dataDir: resolve(root, process.env.DATA_DIR || 'data'), allowedOrigins });
    if (abort.signal.aborted) { await session.stop(); return; }
    const url = await session.ready;
    console.log('Tunnel connected. Checking the public HTTPS address...');
    const probeAbort = new AbortController();
    session.closed.then(error => probeAbort.abort(error || new Error('Internet hosting stopped.')));
    await checkPublicAddress(url, { signal: AbortSignal.any([abort.signal, probeAbort.signal]) });
    const link = siteUrl ? inviteLink(siteUrl, url) : url;
    console.log(`\nMovie Draft event link:\n\n  ${link}\n\nOpen this link on YOUR computer and create the lobby.\nCopy the lobby invite in the app and share it with your players.\n\nKeep this computer awake, online, and this window open throughout the draft.\nPress Ctrl+C to stop. Restarting requires a NEW event link.\n`);
    const error = await session.closed;
    if (error) throw error;
  } catch (error) { if (!abort.signal.aborted) throw error; }
  finally {
    await session?.stop();
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => { console.error(`\nCould not start internet hosting: ${error.message}\nSee README.md for troubleshooting.`); process.exitCode = 1; });
}
