import { test, expect } from '@playwright/test';
import { navigate, openHost } from './helpers.js';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';

test('the host can copy scoring JSON for every drafter after finishing', async ({ page, request }) => {
  async function post(path, data, token) {
    const response = await request.post(path, { data, headers: token ? { Authorization: `Bearer ${token}` } : {} });
    expect(response.ok()).toBeTruthy();
    return response.json();
  }
  const host = await post('/api/lobbies', { name: 'Host', hostPlays: false });
  const path = `/api/lobbies/${host.code}`;
  const player = await post(path + '/join', { name: 'Kam' });
  await post(path + '/join', { name: 'Holly' });
  const command = (type, fields, token = host.token) => post(path + '/commands', { requestId: randomUUID(), type, ...fields }, token);
  const { state } = await command('itemsAdd', { items: [{ title: 'Bird', imdb_id: 'rl2987819009' }] });
  async function award(fields, amount) {
    const { state } = await command('start', fields);
    const roundId = state.rounds.at(-1).id;
    await command('bid', { roundId, expectedBid: 0, amount }, player.token);
    await command('end', { roundId });
  }
  await award({ itemId: state.items[0].id }, 1);
  await award({ title: 'Red One' }, 7);
  const unbid = await command('start', { title: 'No bids' });
  await command('end', { roundId: unbid.state.rounds.at(-1).id });
  const cancelled = await command('start', { title: 'Cancelled' });
  const roundId = cancelled.state.rounds.at(-1).id;
  await command('bid', { roundId, expectedBid: 0, amount: 5 }, player.token);
  await command('cancel', { roundId });

  await page.addInitScript(session => sessionStorage.setItem(`family-draft:${location.origin}`, JSON.stringify(session)), host);
  await page.goto(`/?lobby=${host.code}`);
  await expect(page.locator('#connection')).toHaveText('In sync');
  await navigate(page, 'recap');
  const summary = page.locator('#scoring-export summary');
  await summary.click();
  await expect(page.locator('#scoring-locked')).toBeVisible();
  await expect(page.locator('#scoring-json')).toBeHidden();
  await command('finishDraft');
  await expect(page.locator('#recap-status')).toHaveText('DRAFT COMPLETE');
  await page.getByLabel('Competition ID').fill('kamHolly1');
  await page.getByLabel('Pull-through date').fill('2025-04-01');
  await expect(page.locator('#scoring-release-fields input')).toHaveCount(1);
  await page.getByLabel('2. Red One').fill('tt123');
  await expect(page.getByRole('button', { name: 'Copy JSON' })).toBeHidden();
  await page.getByLabel('2. Red One').fill('rl2841083905');

  const expected = [
    { name: 'Kam', pull_through: '2025-04-01', competition: 'kamHolly1', movies: [
      { title: 'Bird', imdb_id: 'rl2987819009', points: 1 },
      { title: 'Red One', imdb_id: 'rl2841083905', points: 7 }
    ] },
    { name: 'Holly', pull_through: '2025-04-01', competition: 'kamHolly1', movies: [] }
  ];
  await expect(page.getByLabel('Scoring JSON preview')).toHaveValue(JSON.stringify(expected, null, 2));
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.getByRole('button', { name: 'Copy JSON' }).click();
  await expect(page.locator('#toast')).toHaveText('Scoring JSON copied.');
  expect(JSON.parse(await page.evaluate(() => navigator.clipboard.readText()))).toEqual(expected);
  await page.reload();
  await summary.click();
  await expect(page.getByLabel('Scoring JSON preview')).toHaveValue(JSON.stringify(expected, null, 2));

  const playerContext = await page.context().browser().newContext();
  try {
    const playerPage = await playerContext.newPage();
    await playerPage.addInitScript(session => sessionStorage.setItem(`family-draft:${location.origin}`, JSON.stringify(session)), player);
    await playerPage.goto(`/?lobby=${host.code}`);
    await expect(playerPage.locator('#recap-status')).toHaveText('DRAFT COMPLETE');
    await expect(playerPage.locator('#scoring-export')).toBeHidden();
  } finally { await playerContext.close(); }
});

test('a host and phone player complete a synchronized draft and recover from a disconnect', async ({ browser, page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const phoneContext = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  // A player's device clock can be wrong; the countdown must still use server time.
  await phoneContext.addInitScript(() => { const realNow = Date.now; Date.now = () => realNow() + 120000; });
  const phone = await phoneContext.newPage();
  phone.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Movie Draft', exact: true })).toBeVisible();
    await page.screenshot({ path: '.cache/test-results/home-desktop.png', fullPage: true });
    await page.locator('#open-create').click();
    await page.locator('#create-form [name=name]').fill('Kameron');
    await page.locator('#create-form button').click();
    await expect(page.locator('#connection')).toHaveText('In sync');
    const code = await page.locator('#lobby-code').textContent();
    await phone.goto(`/?lobby=${code}`);
    await phone.locator('#join-form [name=name]').fill('Family Player');
    await phone.locator('#join-form button').click();
    await expect(phone.locator('#connection')).toHaveText('In sync');
    await expect(page.locator('#player-count')).toHaveText('2');
    await expect(phone.locator('#host-controls')).toBeHidden();
    await page.locator('[name=duration]').fill('30');
    await page.locator('[name=antiSnipe]').fill('0');
    await page.locator('[name=budget]').fill('50');
    await page.getByRole('button', { name: 'Save settings' }).click();
    await expect(phone.locator('#rules-summary')).toContainText('30s rounds');
    await page.locator('#go-draft').click();
    await page.locator('#next-title').fill('Best movie of the 1990s');
    await page.getByRole('button', { name: 'Start round' }).click();
    await expect(phone.locator('#round-title')).toHaveText('Best movie of the 1990s');
    await expect(phone.locator('#round-status')).toHaveText('BIDDING OPEN');
    const seconds = text => text.split(':').reduce((a, n) => a * 60 + Number(n), 0);
    const [hostTime, phoneTime] = await Promise.all([page.locator('#timer').textContent(), phone.locator('#timer').textContent()]);
    expect(Math.abs(seconds(hostTime) - seconds(phoneTime))).toBeLessThanOrEqual(1);
    await phone.locator('[data-increment="2"]').click();
    await expect(page.locator('#current-bid')).toHaveText('2');
    await expect(phone.locator('[data-increment="1"]')).toBeDisabled();
    await page.locator('#open-custom').click();
    await page.locator('#custom-amount').fill('7');
    await page.getByRole('button', { name: 'Place bid' }).click();
    await expect(phone.locator('#current-bid')).toHaveText('7');
    await page.getByRole('button', { name: 'Pause clock' }).click();
    await expect(phone.locator('#round-status')).toHaveText('PAUSED');
    await expect(phone.locator('#custom-submit')).toBeDisabled();
    await page.getByRole('button', { name: 'Resume clock' }).click();
    await expect(phone.locator('#round-status')).toHaveText('BIDDING OPEN');
    await phone.screenshot({ path: '.cache/test-results/lobby-phone.png', fullPage: true });
    await page.screenshot({ path: '.cache/test-results/lobby-desktop.png', fullPage: true });
    expect(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await phoneContext.setOffline(true);
    await expect(phone.locator('#offline-banner')).toBeVisible();
    await expect(phone.locator('#custom-submit')).toBeDisabled();
    await page.getByRole('button', { name: 'End & award' }).click();
    await page.getByRole('button', { name: 'Confirm', exact: true }).click();
    await expect(page.locator('#round-status')).toHaveText('ROUND COMPLETE');
    await expect(page.locator('#my-budget')).toContainText('43 points left');
    await phoneContext.setOffline(false);
    await expect(phone.locator('#connection')).toHaveText('In sync');
    await navigate(phone, 'recap');
    await expect(phone.locator('#history')).toContainText('Kameron');
    await navigate(phone, 'draft');
    await phone.reload();
    await expect(phone.locator('#connection')).toHaveText('In sync');
    await expect(phone.locator('#player-count')).toHaveText('2');
    await page.reload();
    await expect(page.locator('#host-controls')).toBeVisible();
    await expect(page.locator('#my-budget')).toContainText('43 points left');
    expect(errors).toEqual([]);
  } finally { await phoneContext.close(); }
});

test('a short round closes automatically and a custom total respects the opening price', async ({ page }) => {
  await page.goto('/');
  await page.locator('#open-create').click();
  await page.locator('#create-form [name=name]').fill('Host');
  await page.locator('#create-form button').click();
  await expect(page.locator('#connection')).toHaveText('In sync');
  await page.locator('[name=duration]').fill('5');
  await page.locator('[name=antiSnipe]').fill('0');
  await page.locator('[name=startingBid]').fill('10');
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.locator('#rules-summary')).toContainText('10 point opening');
  await page.locator('#go-draft').click();
  await page.locator('#next-title').fill('One quick pick');
  await page.getByRole('button', { name: 'Start round' }).click();
  await expect(page.locator('[data-increment="1"] small')).toHaveText('10 total');
  await page.locator('#open-custom').click();
  await page.locator('#custom-amount').fill('12');
  await page.getByRole('button', { name: 'Place bid' }).click();
  await expect(page.locator('#current-bid')).toHaveText('12');
  await expect(page.locator('#round-status')).toHaveText('ROUND COMPLETE', { timeout: 10000 });
  await expect(page.locator('#my-budget')).toContainText('188 points left');
  await navigate(page, 'recap');
  await expect(page.locator('#history')).toContainText('12 pts');
});

// Imports, queue management, and final results.
for (const [device, viewport] of [['laptop', { width: 1366, height: 900 }], ['phone', { width: 390, height: 844 }]]) {
  test(`${device}: imports, item queue, images, point adjustments, and final recap`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const errors = []; page.on('pageerror', error => errors.push(error.message));
    await page.route('https://images.example.test/**', route => route.fulfill({ contentType: 'image/svg+xml', path: 'assets/draft-placeholder.svg' }));
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Movie Draft', exact: true })).toBeVisible();
    await page.screenshot({ path: `.cache/test-results/redesign-home-${device}.png`, fullPage: true });
    await page.locator('#open-create').click();
    await page.locator('#create-form [name=name]').fill('Kameron');
    await page.locator('#create-form [name=title]').fill('York Family Movie Draft');
    await page.locator('#create-form button').click();
    await expect(page.locator('#connection')).toHaveText('In sync');
    await expect(page.locator('#view-setup')).toBeVisible();
    await page.locator('#import-file').setInputFiles({ name: 'movies.csv', mimeType: 'text/csv', buffer: Buffer.from('title,imageUrl\nThe Princess Bride,https://images.example.test/princess.svg\n"Back to the Future, Part II",\n') });
    await expect(page.locator('#item-count')).toHaveText('2');
    await page.locator('#item-title').fill('The Incredibles');
    await page.locator('#item-form button').click();
    await expect(page.locator('#item-count')).toHaveText('3');
    await page.getByRole('button', { name: 'Move The Incredibles up', exact: true }).click();
    await expect(page.locator('#setup-items li').nth(1)).toContainText('The Incredibles');
    await page.getByRole('button', { name: 'Move The Incredibles down', exact: true }).click();
    await expect(page.locator('#setup-items li').nth(2)).toContainText('The Incredibles');
    await page.locator('#import-file').setInputFiles({ name: 'bad.csv', mimeType: 'text/csv', buffer: Buffer.from('wrongColumn\nMovie\n') });
    await expect(page.locator('#toast')).toContainText('title column');
    await expect(page.locator('#item-count')).toHaveText('3');
    await page.locator('#import-file').setInputFiles({ name: 'movies.json', mimeType: 'application/json', buffer: Buffer.from('[{"title":"Jurassic Park"}]') });
    await expect(page.locator('#item-count')).toHaveText('4');
    await page.getByRole('button', { name: 'Remove Jurassic Park', exact: true }).click();
    await expect(page.locator('#item-count')).toHaveText('3');
    await page.locator('[name=duration]').fill('60');
    await page.locator('[name=budget]').fill('50');
    await page.locator('[name=antiSnipe]').fill('0');
    await page.locator('[name=allowPointAdjustments]').check();
    await page.getByRole('button', { name: 'Save settings', exact: true }).click();
    await expect(page.locator('#toast')).toContainText('settings saved');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: `.cache/test-results/redesign-settings-${device}.png`, fullPage: true });
    await page.locator('#go-draft').click();
    await openHost(page);
    await page.locator('#start-next').click();
    await expect(page.locator('#round-title')).toHaveText('The Princess Bride');
    await expect(page.locator('#round-image')).toHaveAttribute('src', 'https://images.example.test/princess.svg');
    await expect(page.locator('#draft-order .current')).toContainText('The Princess Bride');
    await expect(page.locator('#next-item-name')).toHaveText('Back to the Future, Part II');
    if (device === 'phone') {
      await page.evaluate(() => window.scrollTo(0, 0));
      await expect(page.locator('#open-custom')).toBeInViewport({ ratio: 1 });
    }
    await page.locator('#open-custom').click();
    await expect(page.locator('#custom-amount')).toBeFocused();
    await page.locator('#custom-amount').fill('7');
    await page.locator('#custom-submit').click();
    await expect(page.locator('#custom-dialog')).not.toBeVisible();
    await expect(page.locator('#current-bid')).toHaveText('7');
    await page.locator('#adjust-points').click();
    await page.locator('#points-amount').fill('5');
    await page.locator('#points-reason').fill('Family trivia bonus');
    await page.locator('#points-form button').click();
    await expect(page.locator('#my-budget')).toContainText('55 points left');
    await page.locator('#pause-round').click();
    await expect(page.locator('#round-status')).toHaveText('PAUSED');
    await page.screenshot({ path: `.cache/test-results/redesign-draft-${device}.png`, fullPage: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.locator('#end-round').click();
    await page.getByRole('button', { name: 'Confirm', exact: true }).click();
    await expect(page.locator('#my-budget')).toContainText('48 points left');
    await expect(page.locator('#players')).toContainText('1 pick won');
    await page.locator('#finish-draft').click();
    await expect(page.locator('#confirm-copy')).toContainText('2 queued items');
    await page.getByRole('button', { name: 'Confirm', exact: true }).click();
    await expect(page.locator('#view-recap')).toBeVisible();
    await expect(page.locator('#recap-status')).toHaveText('DRAFT COMPLETE');
    await expect(page.locator('#recap-activity')).toContainText('Family trivia bonus');
    await expect(page.locator('#recap-activity')).toContainText('Kameron bid 7 points');
    await expect(page.locator('#recap-leaderboard')).toContainText('48 remaining');
    await page.screenshot({ path: `.cache/test-results/redesign-recap-${device}.png`, fullPage: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.locator('#activity-filter').selectOption('points');
    await expect(page.locator('#recap-activity li')).toHaveCount(1);
    const downloadEvent = page.waitForEvent('download');
    await page.locator('#export').click();
    const download = await downloadEvent, content = JSON.parse(await readFile(await download.path(), 'utf8'));
    expect(content.events.some(e => e.type === 'points')).toBe(true);
    expect(JSON.stringify(content)).not.toContain('tokenHash');
    expect(JSON.stringify(content)).not.toContain('requests');
    await page.reload();
    await expect(page.locator('#recap-status')).toHaveText('DRAFT COMPLETE');
    await navigate(page, 'setup');
    await expect(page.locator('#settings-fields [name=duration]')).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Save settings', exact: true })).toBeDisabled();
    await expect(page.locator('#item-title')).toBeDisabled();
    expect(errors).toEqual([]);
  });
}

test('keyboard navigation opens and closes dialogs, and broken images use a safe fallback', async ({ page }) => {
  await page.goto('/');
  await page.locator('#open-create').focus(); await page.keyboard.press('Enter');
  await expect(page.locator('#create-form [name=name]')).toBeFocused();
  await page.keyboard.press('Escape'); await expect(page.locator('#open-create')).toBeFocused();
  await page.locator('#open-create').click();
  await page.locator('#create-form [name=name]').fill('Keyboard host');
  await page.locator('#create-form button').click();
  await expect(page.locator('#connection')).toHaveText('In sync');
  await page.locator('#item-title').fill('<script>alert(1)</script>');
  await page.locator('#item-image').fill('https://images.example.test/missing.png');
  await page.route('https://images.example.test/**', route => route.fulfill({ status: 404, body: '' }));
  await page.locator('#item-form button').click();
  await expect(page.locator('#setup-items')).toContainText('<script>alert(1)</script>');
  await page.locator('#go-draft').click();
  await openHost(page);
  await page.locator('#start-next').click();
  await expect(page.locator('#round-image')).toHaveAttribute('src', './assets/draft-placeholder.svg');
  await expect(page.locator('#round-title')).toHaveText('<script>alert(1)</script>');
});
