import { test, expect } from '@playwright/test';
import http from 'node:http';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { resolve, extname } from 'node:path';
import { createDraftServer } from '../../host/http.js';

const assets = ['index.html', 'app.js', 'imports.js', 'connection.js', 'styles.css', 'assets/popcorn.png', 'assets/draft-placeholder.svg', 'assets/roboto-400.ttf', 'assets/roboto-500.ttf', 'assets/roboto-700.ttf'];
const mime = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.ttf': 'font/ttf' };
const close = server => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });

test('a static /projects/movie-draft/app/ page joins a separate API, shares working invites, and recovers on refresh', async ({ browser, page }) => {
  const staticServer = http.createServer((req, res) => {
    const path = new URL(req.url, 'http://test').pathname.replace(/^\/projects\/movie-draft\/app\//, '') || 'index.html';
    if (!assets.includes(path)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'Content-Type': mime[extname(path)] });
    res.end(readFileSync(resolve(path)));
  });
  staticServer.listen(0, '127.0.0.1'); await once(staticServer, 'listening');
  const site = `http://127.0.0.1:${staticServer.address().port}`;
  const { server: api } = createDraftServer({ allowedOrigins: [site] });
  api.listen(0, '127.0.0.1'); await once(api, 'listening');
  const backend = `http://127.0.0.1:${api.address().port}`;
  const phoneContext = await browser.newContext({ viewport: { width: 390, height: 844 } });
  try {
    await page.addInitScript(() => Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.copiedInvite = text; } } }));
    await page.goto(`${site}/projects/movie-draft/app/?server=${encodeURIComponent(backend)}`);
    await page.locator('#open-create').click();
    await page.locator('#create-form [name=name]').fill('Website host');
    await page.locator('#create-form button').click();
    await expect(page.locator('#connection')).toHaveText('In sync');
    await page.locator('#copy-invite').click();
    const invite = await page.evaluate(() => window.copiedInvite);
    expect(new URL(invite).searchParams.get('server')).toBe(backend);
    expect(new URL(invite).pathname).toBe('/projects/movie-draft/app/');
    const phone = await phoneContext.newPage();
    await phone.goto(invite);
    await phone.locator('#join-form [name=name]').fill('Website player');
    await phone.locator('#join-form button').click();
    await expect(phone.locator('#connection')).toHaveText('In sync');
    await expect(page.locator('#player-count')).toHaveText('2');
    await page.locator('#go-draft').click();
    await page.locator('#next-title').fill('Website rehearsal');
    await page.getByRole('button', { name: 'Start round', exact: true }).click();
    await expect(phone.locator('#round-title')).toHaveText('Website rehearsal');
    await phone.locator('[data-increment="2"]').click();
    await expect(page.locator('#current-bid')).toHaveText('2');
    await page.locator('#pause-round').click();
    await page.reload(); await phone.reload();
    await expect(page.locator('#connection')).toHaveText('In sync');
    await expect(phone.locator('#current-bid')).toHaveText('2');
    await expect(phone.locator('#round-status')).toHaveText('PAUSED');
    await page.locator('#copy-invite').click();
    expect(await page.evaluate(() => window.copiedInvite)).toBe(invite);
    await page.locator('#end-round').click();
    await page.getByRole('button', { name: 'Confirm', exact: true }).click();
    await expect(phone.locator('#round-status')).toHaveText('ROUND COMPLETE');
  } finally { await phoneContext.close(); await close(api); await close(staticServer); }
});

test('the public website explains missing or invalid event links without contacting an API', async ({ page }) => {
  await page.route('https://kameronyork.com/projects/movie-draft/app/**', route => {
    const path = new URL(route.request().url()).pathname.replace('/projects/movie-draft/app/', '') || 'index.html';
    if (assets.includes(path)) return route.fulfill({ path: resolve(path), contentType: mime[extname(path)] });
    return route.abort();
  });
  const apiRequests = [];
  page.on('request', req => { if (new URL(req.url()).pathname.startsWith('/api/')) apiRequests.push(req.url()); });
  await page.goto('https://kameronyork.com/projects/movie-draft/app/');
  await expect(page.locator('#event-notice')).toContainText('invite link from your host');
  await expect(page.locator('#open-create')).toBeDisabled();
  await expect(page.locator('#open-join')).toBeDisabled();
  await page.goto('https://kameronyork.com/projects/movie-draft/app/?server=https://unrelated.example&lobby=12345678');
  await expect(page.locator('#event-notice')).toContainText('invalid');
  await expect(page.locator('#entry-dialog')).not.toBeVisible();
  expect(apiRequests).toEqual([]);
});
