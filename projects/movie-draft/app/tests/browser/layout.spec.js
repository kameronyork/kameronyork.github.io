import { test, expect } from '@playwright/test';
import { navigate, openHost } from './helpers.js';

async function insideViewport(page, selector) {
  const box = await page.locator(selector).boundingBox();
  expect(box, selector).not.toBeNull();
  const viewport = page.viewportSize();
  expect(box.x, selector).toBeGreaterThanOrEqual(-1);
  expect(box.y, selector).toBeGreaterThanOrEqual(-1);
  expect(box.x + box.width, selector).toBeLessThanOrEqual(viewport.width + 1);
  expect(box.y + box.height, selector).toBeLessThanOrEqual(viewport.height + 1);
}

for (const [device, viewport] of [['laptop', { width: 1366, height: 768 }], ['phone', { width: 390, height: 844 }], ['small-phone', { width: 360, height: 740 }]]) {
  test(`${device}: sections fit, long lists scroll, and hamburger navigation works`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto('/');
    await insideViewport(page, '#open-create');
    await insideViewport(page, '#open-join');
    await page.screenshot({ path: `.cache/test-results/standalone-home-${device}.png` });
    await page.locator('#open-create').click();
    await page.locator('#create-form [name=name]').fill('Host');
    await page.locator('#create-form button').click();
    await expect(page.locator('#connection')).toHaveText('In sync');
    await expect(page.locator('#tab-draft')).not.toBeVisible();
    const code = await page.locator('#lobby-code').textContent();
    await page.locator('#import-file').setInputFiles({ name: 'movies.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(Array.from({ length: 50 }, (_, i) => ({ 'Movie Title': `Movie ${i + 1}` })))) });
    await expect(page.locator('#item-count')).toHaveText('50');
    for (let i = 1; i <= 12; i++) expect((await page.request.post(`/api/lobbies/${code}/join`, { data: { name: `Player ${i}` } })).ok()).toBe(true);
    await expect(page.locator('#player-count')).toHaveText('13');
    if (device === 'laptop') {
      await insideViewport(page, '.items-panel');
      await insideViewport(page, '.settings-panel');
    }
    await page.screenshot({ path: `.cache/test-results/standalone-settings-${device}.png`, fullPage: true });
    await navigate(page, 'draft');
    if (device === 'laptop') {
      for (const selector of ['.draft-stage', '.leaderboard-panel', '.order-panel', '#host-controls']) await insideViewport(page, selector);
      expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeLessThanOrEqual(viewport.height + 1);
    } else {
      await insideViewport(page, '#open-custom');
      // Supporting panels may sit below the fold on short phones. Keep the
      // bidding controls readable and verify each section remains reachable.
      for (const selector of ['.leaderboard-panel > summary', '.order-panel > summary', '#host-controls > summary']) {
        await page.locator(selector).scrollIntoViewIfNeeded();
        await expect(page.locator(selector)).toBeInViewport({ ratio: 1 });
      }
      await page.evaluate(() => window.scrollTo(0, 0));
      await expect(page.locator('.leaderboard-panel')).not.toHaveAttribute('open');
    }
    await page.screenshot({ path: `.cache/test-results/standalone-draft-${device}.png` });
    await page.locator('#menu-toggle').click();
    await expect(page.locator('#menu-toggle')).toHaveAttribute('aria-expanded', 'true');
    // A live update must not dismiss the navigation while someone is choosing a screen.
    await page.request.post(`/api/lobbies/${code}/join`, { data: { name: 'Late arrival' } });
    await expect(page.locator('#player-count')).toHaveText('14');
    await expect(page.locator('#navigation-dialog')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#menu-toggle')).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator('#menu-toggle')).toBeFocused();
    if (device !== 'laptop') await page.locator('.order-panel > summary').click();
    await page.locator('#draft-order li').last().scrollIntoViewIfNeeded();
    await expect(page.locator('#draft-order li').last()).toBeInViewport();
    await openHost(page);
    if (device !== 'laptop') {
      await page.setViewportSize({ ...viewport, height: 650 });
      await expect(page.locator('#host-controls')).toHaveAttribute('open');
      await page.setViewportSize(viewport);
      await expect(page.locator('#host-controls')).toHaveAttribute('open');
    }
    await page.locator('#start-next').click();
    await expect(page.locator('#round-status')).toHaveText('BIDDING OPEN');
    await expect(page.locator('#round-title')).toHaveText('Movie 1');
    await page.locator('#pause-round').click();
    await expect(page.locator('#round-status')).toHaveText('PAUSED');
    await navigate(page, 'recap');
    await expect(page.locator('#recap-activity')).toContainText('Host paused the round');
    if (device === 'laptop') for (const selector of ['.recap-stats', '.recap-grid > .panel:first-child', '.recap-grid > .panel:last-child']) await insideViewport(page, selector);
    await page.screenshot({ path: `.cache/test-results/standalone-recap-${device}.png`, fullPage: true });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(viewport.width);
    await navigate(page, 'setup');
    await expect(page.locator('#settings-fields [name=duration]')).toBeDisabled();
    await page.locator('#settings-fields [name=allowPointAdjustments]').scrollIntoViewIfNeeded();
    await expect(page.locator('#settings-fields [name=allowPointAdjustments]')).toBeInViewport();
  });
}

// Portrait posters, long titles, and short screens.
async function checkRoundSpacing(page) {
  const geometry = await page.evaluate(() => {
    const rect = selector => {
      const { x, y, width, height, top, right, bottom, left } = document.querySelector(selector).getBoundingClientRect();
      return { x, y, width, height, top, right, bottom, left };
    };
    const image = document.querySelector('#round-image');
    const box = rect('#round-image');
    const scale = Math.min(box.width / image.naturalWidth, box.height / image.naturalHeight);
    return { focus: rect('.round-focus'), poster: box, clock: rect('.clock-wrap'), bid: rect('.bid-panel'), help: rect('#bid-help'), stage: rect('.draft-stage'), host: rect('#host-controls'), visiblePosterHeight: image.naturalHeight * scale, pageWidth: document.documentElement.scrollWidth, viewportWidth: innerWidth };
  });
  for (const part of ['poster', 'clock']) {
    expect(geometry[part].top, `${part} top`).toBeGreaterThanOrEqual(geometry.focus.top + 7);
    expect(geometry[part].bottom, `${part} bottom`).toBeLessThanOrEqual(geometry.focus.bottom - 7);
  }
  expect(Math.abs(geometry.poster.y + geometry.poster.height / 2 - geometry.clock.y - geometry.clock.height / 2)).toBeLessThan(1);
  expect(geometry.poster.right + 12).toBeLessThanOrEqual(geometry.clock.left);
  expect(geometry.focus.bottom).toBeLessThanOrEqual(geometry.bid.top + 1);
  expect(geometry.help.bottom).toBeLessThanOrEqual(geometry.stage.bottom - 8);
  expect(geometry.stage.bottom + 8).toBeLessThanOrEqual(geometry.host.top);
  expect(geometry.visiblePosterHeight).toBeGreaterThanOrEqual(105);
  expect(geometry.clock.height).toBeGreaterThanOrEqual(108);
  expect(geometry.pageWidth).toBeLessThanOrEqual(geometry.viewportWidth);
}

for (const [label, viewport] of [
  ['laptop', { width: 1366, height: 768 }],
  ['screenshot-size', { width: 1365, height: 599 }],
  ['short-laptop', { width: 1280, height: 650 }],
  ['narrow-laptop', { width: 1024, height: 700 }],
  ['phone', { width: 390, height: 844 }],
  ['small-phone', { width: 360, height: 740 }]
]) {
  test(`${label}: real portrait poster, timer, and bid controls never overlap or clip`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.route('https://posters.test/**', route => route.fulfill({ path: 'tests/browser/fixtures/portrait-poster.jpg', contentType: 'image/jpeg' }));
    await page.goto('/');
    await expect(page.locator('.brand-logo')).toHaveAttribute('src', './assets/popcorn.png');
    await expect.poll(() => page.locator('.brand-logo').evaluate(image => image.complete && image.naturalWidth > 0)).toBe(true);
    await page.locator('#open-create').click();
    await page.locator('#create-form [name=name]').fill('Kameron');
    await page.locator('#create-form button').click();
    await expect(page.locator('#connection')).toHaveText('In sync');
    await page.locator('#import-file').setInputFiles({ name: 'posters.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify([
      { 'Movie Title': 'By Any Means', 'Image URL': 'https://posters.test/poster.jpg' },
      { 'Movie Title': 'Tom and Jerry: Forbidden Compass', 'Image URL': 'https://posters.test/next.jpg' },
      { 'Movie Title': 'A Very Long Movie Title That Must Wrap Across Multiple Lines Without Clipping the Timer or Controls', 'Image URL': 'https://posters.test/long.jpg' }
    ])) });
    await expect(page.locator('#item-count')).toHaveText('3');
    await navigate(page, 'draft');
    await openHost(page);
    await page.locator('#start-next').click();
    await expect(page.locator('#round-status')).toHaveText('BIDDING OPEN');
    await expect.poll(() => page.locator('#round-image').evaluate(image => image.complete && image.naturalWidth > 0)).toBe(true);
    await checkRoundSpacing(page);
    await page.locator('#pause-round').click();
    await expect(page.locator('#round-status')).toHaveText('PAUSED');
    await checkRoundSpacing(page);
    await page.locator('#end-round').click();
    await page.getByRole('button', { name: 'Confirm', exact: true }).click();
    await expect(page.locator('#round-status')).toHaveText('ROUND COMPLETE');
    await checkRoundSpacing(page);
    if (viewport.width > 760 && viewport.height <= 700) await page.locator('#host-controls > summary').click();
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.screenshot({ path: `.cache/test-results/spacing-complete-${label}.png` });
    await openHost(page);
    await page.locator('#start-next').click();
    await page.locator('#end-round').click();
    await page.getByRole('button', { name: 'Confirm', exact: true }).click();
    await page.locator('#start-next').click();
    await expect(page.locator('#round-title')).toContainText('A Very Long Movie Title');
    await checkRoundSpacing(page);
    await page.screenshot({ path: `.cache/test-results/spacing-long-title-${label}.png` });
  });
}
