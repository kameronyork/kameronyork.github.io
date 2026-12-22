import http from 'node:http';
import { readFileSync, writeFileSync, renameSync, mkdirSync, existsSync } from 'node:fs';
import { resolve, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Auction, DraftError } from './auction.js';

const publicDir = fileURLToPath(new URL('../', import.meta.url));
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ttf': 'font/ttf', '.txt': 'text/plain; charset=utf-8' };
const send = (res, status, value) => {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
};
async function body(req) {
  const chunks = []; let bytes = 0;
  for await (const part of req) {
    bytes += part.length;
    if (bytes > 1200000) throw new DraftError('Request is too large (maximum 1.2 MB).', 413);
    chunks.push(part);
  }
  const text = Buffer.concat(chunks, bytes).toString('utf8');
  try { const value = JSON.parse(text); if (!value || typeof value !== 'object' || Array.isArray(value)) throw 0; return value; }
  catch { throw new DraftError('Send a valid JSON object.'); }
}

export function createDraftServer({ dataDir, allowedOrigins = [], now = Date.now, logger = console } = {}) {
  let state;
  const file = dataDir && resolve(dataDir, 'lobbies.json');
  if (dataDir) {
    mkdirSync(dataDir, { recursive: true });
    if (existsSync(file)) state = JSON.parse(readFileSync(file, 'utf8'));
  }
  const listeners = new Map(), rates = new Map();
  let server;
  const auction = new Auction({ state, now, persist: value => {
    if (!file) return;
    writeFileSync(`${file}.tmp`, JSON.stringify(value), { mode: 0o600 });
    renameSync(`${file}.tmp`, file);
  }, changed: code => {
    // Defer snapshots until the transaction commits completely.
    queueMicrotask(() => { for (const wake of [...(listeners.get(code) || [])]) wake(); });
  } });
  const rateLimit = (key, limit) => {
    let entry = rates.get(key);
    if (!entry || entry.reset < now()) { entry = { count: 0, reset: now() + 60000 }; rates.set(key, entry); }
    if (++entry.count > limit) throw new DraftError('Too many requests. Please wait a minute.', 429);
  };
  server = http.createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    try {
      const url = new URL(req.url, 'http://draft.local');
      const origin = req.headers.origin;
      const sameOrigin = origin && [ `http://${req.headers.host}`, `https://${req.headers.host}` ].includes(origin);
      if (origin && !sameOrigin && !allowedOrigins.includes(origin)) throw new DraftError('This webpage is not allowed to connect to this draft server.', 403);
      if (origin) { res.setHeader('Access-Control-Allow-Origin', origin); res.setHeader('Vary', 'Origin'); }
      if (req.method === 'OPTIONS') {
        res.writeHead(204, { 'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'Authorization, Content-Type', 'Access-Control-Max-Age': '600' }); res.end(); return;
      }
      if (url.pathname === '/api/time' && req.method === 'GET') return send(res, 200, { serverNow: now() });
      if (url.pathname === '/api/health' && req.method === 'GET') return send(res, 200, { ok: true });
      if (url.pathname === '/api/lobbies' && req.method === 'POST') {
        rateLimit(`create:${req.socket.remoteAddress}`, 20);
        return send(res, 201, auction.create(await body(req)));
      }
      const match = url.pathname.match(/^\/api\/lobbies\/([A-Fa-f0-9]{8})(?:\/(join|commands|export))?$/);
      if (match) {
        const code = match[1].toUpperCase(), action = match[2];
        if (action === 'join' && req.method === 'POST') {
          rateLimit(`join:${req.socket.remoteAddress}`, 120);
          return send(res, 201, auction.join(code, await body(req)));
        }
        const token = req.headers.authorization?.replace(/^Bearer /, '');
        const member = auction.authenticate(code, token);
        if (action === 'commands' && req.method === 'POST') {
          rateLimit(`command:${member.id}`, 240);
          const result = auction.command(code, token, await body(req));
          return send(res, 200, { ...result, state: auction.snapshot(code) });
        }
        if (action === 'export' && req.method === 'GET') {
          if (member.id !== auction.room(code).hostId) throw new DraftError('Only the host can export the draft.', 403);
          return send(res, 200, auction.snapshot(code));
        }
        if (!action && req.method === 'GET') {
          const snapshot = auction.snapshot(code);
          if (Number(url.searchParams.get('version') ?? -1) !== snapshot.version) return send(res, 200, snapshot);
          // Held requests wake immediately on any change, or after 20s as a heartbeat.
          const waiting = listeners.get(code) || new Set();
          if (waiting.size >= 150) throw new DraftError('Too many connections to this lobby.', 429);
          listeners.set(code, waiting);
          const cleanup = () => { clearTimeout(timer); waiting.delete(wake); res.off('close', cleanup); };
          const wake = () => { cleanup(); try { send(res, 200, auction.snapshot(code)); } catch { send(res, 503, { error: 'Draft storage is temporarily unavailable.' }); } };
          const timer = setTimeout(wake, 20000);
          waiting.add(wake); res.on('close', cleanup);
          return;
        }
        throw new DraftError('Method not allowed.', 405);
      }
      if (url.pathname.startsWith('/api/')) throw new DraftError('Endpoint not found.', 404);
      if (req.method !== 'GET' && req.method !== 'HEAD') throw new DraftError('Method not allowed.', 405);
      const assets = { '/': 'index.html', '/index.html': 'index.html', '/app.js': 'app.js', '/imports.js': 'imports.js', '/connection.js': 'connection.js', '/styles.css': 'styles.css' };
      for (const name of ['popcorn.png', 'draft-placeholder.svg', 'roboto-400.ttf', 'roboto-500.ttf', 'roboto-700.ttf', 'Roboto-LICENSE.txt']) assets[`/assets/${name}`] = `assets/${name}`;
      const asset = assets[url.pathname];
      if (!asset) throw new DraftError('Page not found.', 404);
      res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' https:; font-src 'self'; connect-src 'self' https: http:; base-uri 'none'; frame-ancestors 'none'");
      const bytes = readFileSync(resolve(publicDir, asset));
      res.writeHead(200, { 'Content-Type': types[extname(asset)], 'Cache-Control': 'no-cache' });
      res.end(req.method === 'HEAD' ? undefined : bytes);
    } catch (error) {
      if (!(error instanceof DraftError)) logger.error('Draft request failed:', error.message);
      send(res, error.status || 500, { error: error instanceof DraftError ? error.message : 'The server could not save or process this action. Please try again.' });
    }
  });
  const interval = setInterval(() => {
    try { auction.tick(); } catch (error) { logger.error('Could not finalize round:', error.message); }
    for (const [key, rate] of rates) if (rate.reset < now()) rates.delete(key);
  }, 100);
  interval.unref();
  server.on('close', () => clearInterval(interval));
  return { server, auction };
}
