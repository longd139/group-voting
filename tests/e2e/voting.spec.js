const { test, expect } = require('@playwright/test');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const config = require('../../src/config');
const { openDatabase, seedIfEmpty } = require('../../src/db');
const { createApp } = require('../../src/app');
const { setPollManualClosed } = require('../../src/adminService');

let db, server, url, now;
test.beforeEach(async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'group-voting-e2e-'));
  db = openDatabase(path.join(directory, 'test.db'));
  seedIfEmpty(db, config.defaultPoll);
  setPollManualClosed(db, { closed: false });
  now = Date.now();
  const app = createApp({ db, config: { ...config,
    admin: { ...config.admin, password: 'e2e-only-password' } },
    nowProvider: () => now });
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  url = 'http://127.0.0.1:' + server.address().port;
});
test.afterEach(async () => {
  if (server) await new Promise(resolve => server.close(resolve));
  if (db?.open) db.close();
});

async function identity(page) {
  await page.goto(url);
  await page.locator('#fullName').fill('Test Student');
  await page.locator('#email').fill('e2e@example.com');
  await page.locator('#studentId').fill('E2E123');
}
async function login(page) {
  await page.goto(url + '/admin');
  await page.locator('#admin-password').fill('e2e-only-password');
  await page.locator('#admin-login-btn').click();
  await expect(page.locator('#admin-dashboard')).toBeVisible();
}

test('mobile vote, saved receipt, admin close and public results', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await identity(page);
  await page.locator('#identity-submit-btn').click();
  await page.locator('.group-option').first().click();
  await page.locator('#submit-btn').click();
  await expect(page.locator('#confirm-dialog')).toBeVisible();
  await page.locator('#confirm-send-btn').click();
  await expect(page.locator('#global-alert')).toContainText('Gửi phiếu thành công');
  expect(db.prepare('SELECT COUNT(*) AS n FROM votes').get().n).toBe(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.reload();
  await expect(page.locator('#already-voted-banner')).toBeVisible();
  await page.setViewportSize({ width: 1366, height: 900 });
  await login(page);
  await expect(page.locator('#admin-total-votes')).toHaveText('1 phiếu');
  await page.locator('#btn-close-poll').click();
  await expect(page.locator('#admin-poll-status')).toContainText('Đã đóng');
  await page.goto(url);
  await expect(page.locator('#results-section')).toBeVisible();
  await expect(page.locator('#total-votes-badge')).toHaveText('1 phiếu');
});

test('network error retains identity and permits retry', async ({ page }) => {
  await identity(page);
  await page.route('**/api/votes/check', route => route.abort());
  await page.locator('#identity-submit-btn').click();
  await expect(page.locator('#identity-feedback')).toContainText('Lỗi kết nối');
  await expect(page.locator('#studentId')).toHaveValue('E2E123');
  await expect(page.locator('#identity-submit-btn')).toBeEnabled();
  await page.unroute('**/api/votes/check');
  await page.locator('#identity-submit-btn').click();
  await expect(page.locator('#vote-form')).toBeVisible();
});

test('stalled request times out and restores submit button', async ({ page }) => {
  await identity(page);
  await page.route('**/api/votes/check', () => {});
  await page.locator('#identity-submit-btn').click();
  await expect(page.locator('#identity-feedback')).toContainText('Lỗi kết nối', { timeout: 25000 });
  await expect(page.locator('#identity-submit-btn')).toBeEnabled();
  await expect(page.locator('#studentId')).toHaveValue('E2E123');
});

for (const button of ['#btn-open-poll', '#btn-close-poll', '#btn-sync-sheet']) {
  test('expired admin action returns to login: ' + button, async ({ page }) => {
    await login(page);
    now += 5 * 60 * 60 * 1000;
    await page.locator(button).click();
    await expect(page.locator('#admin-login-card')).toBeVisible();
    await expect(page.locator('#admin-alert')).toContainText('hết hạn');
  });
}
