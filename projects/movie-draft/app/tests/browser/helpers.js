import { expect } from '@playwright/test';

export async function navigate(page, view) {
  await page.locator('#menu-toggle').click();
  await page.locator(`#tab-${view}`).click();
  await expect(page.locator('#navigation-dialog')).not.toBeVisible();
}

export async function openHost(page) {
  if (!await page.locator('#host-controls').evaluate(element => element.open)) await page.locator('#host-controls > summary').click();
}
