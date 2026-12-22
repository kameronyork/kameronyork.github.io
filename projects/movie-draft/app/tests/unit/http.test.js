import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import http, { request as httpRequest } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { startInternetDraft, checkPublicAddress } from '../../host/internet.js';
import { connection, inviteLink, serverOrigin, websiteOrigins } from '../../connection.js';
import { createDraftServer } from '../../host/http.js';

async function fixture(options = {}) {
  const { server, auction } = createDraftServer(options);
  server.listen(0, '127.0.0.1'); await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  async function call(path, data, token, headers = {}) {
    const response = await fetch(base + path, { method: data ? 'POST' : 'GET', headers: { ...(data ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers }, body: data ? JSON.stringify(data) : undefined });
    return { status: response.status, data: await response.json(), headers: response.headers };
  }
  const close = () => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
  return { base, call, close, auction };
}

test('independent clients receive immediate updates, race fairly, and reconnect to the latest state', async t => {
  const f = await fixture(); t.after(f.close);
  const host = (await f.call('/api/lobbies', { name: 'Host' })).data;
  const path = `/api/lobbies/${host.code}`;
  const alice = (await f.call(path + '/join', { name: 'Alice' })).data;
  const bob = (await f.call(path + '/join', { name: 'Bob' })).data;
  const initial = (await f.call(path, null, alice.token)).data;
  const waiting = f.call(path + `?version=${initial.version}`, null, alice.token);
  const started = await f.call(path + '/commands', { requestId: 'start', type: 'start', title: 'A movie' }, host.token);
  const live = (await waiting).data;
  assert.equal(live.rounds[0].title, 'A movie'); assert.equal(live.version, started.data.state.version);
  const bid = { type: 'bid', amount: 5, expectedBid: 0, roundId: live.rounds[0].id };
  const results = await Promise.all([f.call(path + '/commands', { ...bid, requestId: 'alice' }, alice.token), f.call(path + '/commands', { ...bid, requestId: 'bob' }, bob.token)]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
  const reconnected = (await f.call(path, null, bob.token)).data;
  assert.equal(reconnected.rounds[0].bids.length, 1); assert.equal(reconnected.rounds[0].currentBid, 5);
  assert.equal((await f.call(path + '/commands', { type: 'pause', requestId: 'unauthorized', roundId: bid.roundId }, alice.token)).status, 403);
  assert.equal((await f.call(path)).status, 401);
  assert.equal((await f.call(path + '/export', null, alice.token)).status, 403);
  assert.equal((await f.call(path + '/export', null, host.token)).status, 200);
});

test('CORS allows configured Pages origin and rejects other websites; static paths are confined', async t => {
  const f = await fixture({ allowedOrigins: ['https://kameronyork.com'] }); t.after(f.close);
  const good = await f.call('/api/time', null, null, { Origin: 'https://kameronyork.com' });
  assert.equal(good.status, 200); assert.equal(good.headers.get('access-control-allow-origin'), 'https://kameronyork.com');
  assert.equal((await f.call('/api/time', null, null, { Origin: 'https://other.example' })).status, 403);
  const preflight = await fetch(f.base + '/api/lobbies', { method: 'OPTIONS', headers: { Origin: 'https://kameronyork.com', 'Access-Control-Request-Headers': 'authorization,content-type' } });
  assert.equal(preflight.status, 204);
  const page = await fetch(f.base); assert.equal(page.status, 200); assert.match(await page.text(), /Create Lobby/);
  for (const path of ['/host/index.js', '/host/runtime-win-x64.zip', '/.cache/runtime/node.exe']) assert.equal((await fetch(f.base + path)).status, 404);
  assert.equal((await fetch(f.base + '/data/lobbies.json')).status, 404);
  const malformed = await fetch(f.base + '/api/lobbies', { method: 'POST', body: 'not-json' }); assert.equal(malformed.status, 400);
});

test('persisted HTTP sessions survive a server restart with the same data directory', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'family-draft-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const first = await fixture({ dataDir: dir });
  let host;
  try { host = (await first.call('/api/lobbies', { name: 'Host' })).data; }
  finally { await first.close(); }
  const second = await fixture({ dataDir: dir }); t.after(second.close);
  assert.equal((await second.call(`/api/lobbies/${host.code}`, null, host.token)).data.members[0].name, 'Host');
});

test('JSON names preserve UTF-8 characters split across network chunks', async t => {
  const f = await fixture(); t.after(f.close);
  const name = 'Zoë 🎬', payload = Buffer.from(JSON.stringify({ name }));
  const cut = payload.indexOf(Buffer.from('🎬')) + 2;
  const result = await new Promise((resolve, reject) => {
    const req = httpRequest(f.base + '/api/lobbies', { method: 'POST', headers: { 'Content-Type': 'application/json' } }, res => {
      let text = ''; res.on('data', part => { text += part; });
      res.on('end', () => { try { resolve({ status: res.statusCode, data: JSON.parse(text) }); } catch (error) { reject(error); } });
      res.on('error', reject);
    });
    req.on('error', reject);
    req.write(payload.subarray(0, cut));
    setTimeout(() => req.end(payload.subarray(cut)), 20);
  });
  assert.equal(result.status, 201);
  assert.equal((await f.call(`/api/lobbies/${result.data.code}`, null, result.data.token)).data.members[0].name, name);
});

test('HTTPS tunnel origin supports lobby creation, joining, and live updates without a separate CORS configuration', async t => {
  const f = await fixture(); t.after(f.close);
  const headers = { Host: 'family-draft.trycloudflare.com', Origin: 'https://family-draft.trycloudflare.com' };
  // Node fetch normalizes Host; use HTTP directly to emulate the tunnel proxy.
  const call = (path, data, token, extra = headers) => new Promise((resolve, reject) => {
    const req = httpRequest(f.base + path, {
      method: data ? 'POST' : 'GET',
      headers: { ...extra, ...(data ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    }, res => {
      let body = '';
      res.on('data', chunk => { body += chunk; });
      res.on('error', reject);
      res.on('end', () => {
        try { resolve({ status: res.statusCode, data: JSON.parse(body), headers: new Headers(res.headers) }); }
        catch (error) { reject(error); }
      });
    });
    req.on('error', reject); req.end(data ? JSON.stringify(data) : undefined);
  });
  const created = await call('/api/lobbies', { name: 'Internet host' });
  assert.equal(created.status, 201);
  assert.equal(created.headers.get('access-control-allow-origin'), headers.Origin);
  const host = created.data, path = `/api/lobbies/${host.code}`;
  const joined = await call(path + '/join', { name: 'Internet player' });
  assert.equal(joined.status, 201);
  const player = joined.data;
  const initial = (await call(path, null, player.token)).data;
  const waiting = call(path + `?version=${initial.version}`, null, player.token);
  const start = await call(path + '/commands', { type: 'start', requestId: 'internet-start', title: 'Internet round' }, host.token);
  assert.equal(start.status, 200);
  assert.equal((await waiting).data.rounds[0].title, 'Internet round');
  assert.equal((await call('/api/time', null, null, { ...headers, Origin: 'https://unrelated.example' })).status, 403);
});

test('draft imports larger than 16 KB work and branded assets are served with correct types', async t => {
  const f = await fixture(); t.after(f.close);
  const host = (await f.call('/api/lobbies', { name: 'Host' })).data;
  const items = Array.from({ length: 200 }, (_, i) => ({ title: `Movie ${i}`, imageUrl: `https://example.com/${'a'.repeat(100)}.png` }));
  const result = await f.call(`/api/lobbies/${host.code}/commands`, { requestId: 'import', type: 'itemsAdd', items }, host.token);
  assert.equal(result.status, 200); assert.equal(result.data.state.items.length, 200);
  for (const [asset, type] of [['/assets/popcorn.png', 'image/png'], ['/assets/roboto-400.ttf', 'font/ttf'], ['/imports.js', 'text/javascript; charset=utf-8']]) {
    const response = await fetch(f.base + asset);
    assert.equal(response.status, 200); assert.equal(response.headers.get('content-type'), type);
  }
  const oversized = await f.call('/api/lobbies', { name: 'a'.repeat(1200001) });
  assert.equal(oversized.status, 413);
});

// Desktop host lifecycle.
async function options(t, code) {
  const directory = await mkdtemp(join(tmpdir(), 'draft-internet-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return {
    executable: process.execPath, prefixArgs: ['-e', code, '--'], port: 0,
    dataDir: join(directory, 'data'), configDir: directory, startupTimeout: 5000,
  };
}

const connected = `process.stderr.write('https://test-draft.trycloudflare.com\\nRegistered tunnel connection\\n');`;

test('internet launcher serves the app on loopback and stops its own tunnel and server', async t => {
  const session = await startInternetDraft(await options(t, connected + 'setInterval(() => {}, 1000);'));
  t.after(session.stop);
  assert.equal(await session.ready, 'https://test-draft.trycloudflare.com');
  assert.match(session.localUrl, /^http:\/\/127\.0\.0\.1:/);
  assert.deepEqual(await (await fetch(session.localUrl + '/api/health')).json(), { ok: true });
  await checkPublicAddress(session.localUrl, { timeout: 5000 });
  assert.match(await (await fetch(session.localUrl)).text(), /Create Lobby/);
  await session.stop();
  assert.equal(await session.closed, undefined);
  assert.ok(session.tunnel.exitCode !== null || session.tunnel.signalCode !== null);
  await assert.rejects(fetch(session.localUrl + '/api/health'));
});

test('a tunnel that exits before connecting fails startup and releases the server port', async t => {
  const session = await startInternetDraft(await options(t, 'process.stderr.write("Connection refused"); process.exit(1);'));
  t.after(session.stop);
  await assert.rejects(session.ready, /tunnel stopped/);
  assert.match((await session.closed).message, /Connection refused/);
  await assert.rejects(fetch(session.localUrl + '/api/health'));
});

test('a tunnel that never connects times out and is stopped', async t => {
  const config = await options(t, 'setInterval(() => {}, 1000);');
  const session = await startInternetDraft({ ...config, startupTimeout: 200 });
  t.after(session.stop);
  await assert.rejects(session.ready, /did not connect/);
  assert.match((await session.closed).message, /did not connect/);
  assert.ok(session.tunnel.exitCode !== null || session.tunnel.signalCode !== null);
});

test('an occupied app port is rejected without reusing or stopping the existing service', async t => {
  const existing = http.createServer((req, res) => res.end('existing service'));
  existing.listen(0, '127.0.0.1'); await once(existing, 'listening');
  t.after(() => new Promise(resolve => { existing.close(resolve); existing.closeAllConnections(); }));
  const config = await options(t, 'process.exit(1);');
  const port = existing.address().port;
  await assert.rejects(startInternetDraft({ ...config, port }), /already in use/);
  assert.equal(await (await fetch(`http://127.0.0.1:${port}`)).text(), 'existing service');
});

test('losing an established tunnel shuts down the owned app server', async t => {
  const session = await startInternetDraft(await options(t, connected + 'setTimeout(() => process.exit(1), 300);'));
  t.after(session.stop);
  await session.ready;
  assert.match((await session.closed).message, /tunnel stopped/);
  await assert.rejects(fetch(session.localUrl + '/api/health'));
});

test('public readiness rejects an HTTP page that is not the app health endpoint', async t => {
  const unrelated = http.createServer((req, res) => res.end('<html>Unrelated page</html>'));
  unrelated.listen(0, '127.0.0.1'); await once(unrelated, 'listening');
  t.after(() => new Promise(resolve => { unrelated.close(resolve); unrelated.closeAllConnections(); }));
  await assert.rejects(checkPublicAddress(`http://127.0.0.1:${unrelated.address().port}`, { timeout: 150 }), /usable share link has not been verified/);
});

// Static website event links.
const api = 'https://family-event.trycloudflare.com';

test('the static website requires an event link, while local and tunnel pages use their own API', () => {
  for (const origin of websiteOrigins) assert.equal(connection(origin + '/projects/movie-draft/app/').available, false);
  assert.deepEqual(connection('http://localhost:3000/'), { apiBase: '', available: true });
  assert.deepEqual(connection(api), { apiBase: '', available: true });
});

test('website invites preserve the event server and lobby when copied again', () => {
  const link = inviteLink('https://kameronyork.com/projects/movie-draft/app/?discard=this#old', api, 'A1B2C3D4');
  const parsed = new URL(link);
  assert.equal(parsed.pathname, '/projects/movie-draft/app/');
  assert.equal(parsed.searchParams.get('server'), api);
  assert.equal(parsed.searchParams.get('lobby'), 'A1B2C3D4');
  assert.equal(parsed.searchParams.has('discard'), false);
  assert.equal(parsed.hash, '');
  assert.deepEqual(connection(link), { apiBase: api, available: true });
  assert.equal(inviteLink(link, connection(link).apiBase, 'A1B2C3D4'), link);
});

test('untrusted or malformed backend addresses fail closed before requesting credentials', () => {
  for (const value of ['https://unrelated.example', 'http://family-event.trycloudflare.com', 'https://family-event.trycloudflare.com.evil.example', 'https://user:pass@family-event.trycloudflare.com', api + '/other', api + '?token=secret', api + '#fragment', 'http://127.0.0.1:3000', 'javascript:alert(1)', '']) {
    assert.throws(() => serverOrigin(value, 'https://kameronyork.com/projects/movie-draft/app/'));
    const result = connection('https://kameronyork.com/projects/movie-draft/app/?server=' + encodeURIComponent(value));
    assert.equal(result.available, false); assert.equal(result.apiBase, '');
  }
});

test('local split-origin previews are supported without allowing HTTP servers on the public website', () => {
  assert.equal(serverOrigin('http://127.0.0.1:4200', 'http://127.0.0.1:4100/projects/movie-draft/app/'), 'http://127.0.0.1:4200');
  assert.throws(() => serverOrigin('http://192.168.1.10:3000', 'https://kameronyork.com/projects/movie-draft/app/'));
  assert.equal(serverOrigin('https://draft-api.kameronyork.com'), 'https://draft-api.kameronyork.com');
});
