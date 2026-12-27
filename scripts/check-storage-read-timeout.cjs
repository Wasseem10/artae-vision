// Local QA: another tab holds a native IndexedDB write lock during workspace loading.
// Synthetic history only; this does not measure detector accuracy or disk durability.
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs/promises');
const { chromium } = require(require.resolve('playwright', { paths: [path.resolve(__dirname, '../apps/web')] }));
const url = process.env.ARTAE_TEST_URL || 'http://127.0.0.1:3350/live';
const origin = new URL(url).origin;
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname), 'Local QA only');

async function main() {
  const output = path.resolve(__dirname, '../artifacts/storage-read-timeout');
  await fs.mkdir(output, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 1400, height: 1000 } });
    await context.route('**/*', route => {
      const target = new URL(route.request().url());
      return target.origin !== origin || target.pathname.startsWith('/api/')
        ? route.fulfill({ status: 503, contentType: 'application/json', body: '{}' }) : route.continue();
    });
    const errors = [], page = await context.newPage(), blocker = await context.newPage();
    for (const tab of [page, blocker]) tab.on('pageerror', error => errors.push(error.message));
    await page.goto(url);
    await page.getByRole('button', { name: 'Start agent', exact: true }).waitFor();
    const empty = page.getByText('No saved sessions yet. Your completed runs will appear here.', { exact: true });
    await empty.waitFor();
    await blocker.goto(`${origin}/privacy`);
    await blocker.evaluate(async () => {
      const db = await new Promise((resolve, reject) => {
        const open = indexedDB.open('artae-browser-sessions', 2);
        open.onsuccess = () => resolve(open.result); open.onerror = () => reject(open.error);
      });
      await new Promise((resolve, reject) => {
        const tx = db.transaction('sessions', 'readwrite');
        tx.objectStore('sessions').put({ key: 'guest/read-fixture', id: 'read-fixture', scope: 'guest',
          name: 'Read timeout fixture', job: 'fall', createdAt: '2026-12-26T12:00:00Z', clips: [],
          events: [{ id: 'read-event', at: 5, title: 'Synthetic saved incident', visibility: .8 }] });
        tx.oncomplete = resolve; tx.onabort = () => reject(tx.error);
      });
      const tx = db.transaction(['sessions', 'clips'], 'readwrite');
      window.__readBlocker = { held: true, finished: false };
      tx.oncomplete = tx.onabort = () => { window.__readBlocker.finished = true; db.close(); };
      const keepAlive = () => {
        const request = tx.objectStore('sessions').getKey('guest/read-fixture');
        request.onsuccess = () => { if (window.__readBlocker.held) keepAlive(); };
      };
      keepAlive();
    });
    await page.bringToFront();
    await page.reload();
    const loading = page.getByRole('button', { name: 'Loading your workspace…', exact: true });
    await loading.waitFor();
    assert.equal(await loading.isEnabled(), false);
    if (process.argv.includes('--expect-unbounded-read')) {
      await page.waitForTimeout(16500);
      assert.equal(await loading.isVisible(), true);
      assert.equal(await page.getByText(/Device history is unavailable/).count(), 0);
      console.log('BASELINE: workspace still waiting after 16.5 seconds under a cross-tab write lock');
      return;
    }
    assert.equal(await empty.count(), 0, 'Loading is not proof of empty history');
    assert.equal(await page.locator('#history').getByRole('button', { name: 'Loading history…', exact: true }).isEnabled(), false);
    const warning = page.getByText(/Device history is unavailable/);
    await warning.waitFor({ timeout: 20000 });
    assert.equal(await empty.count(), 0, 'Unavailable history must not be described as empty');
    const start = page.getByRole('button', { name: 'Start agent', exact: true });
    assert.equal(await start.isEnabled(), true, 'Unavailable history must not indefinitely block monitoring');
    const fixture = page.locator('#history').getByRole('button').filter({ hasText: 'Read timeout fixture' });
    assert.equal(await fixture.count(), 0);
    await blocker.evaluate(() => { window.__readBlocker.held = false; });
    await blocker.waitForFunction(() => window.__readBlocker.finished);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await fixture.count(), 0, 'A timed-out read must not inject history after lock release');
    await page.screenshot({ path: path.join(output, 'desktop.png'), fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    await warning.scrollIntoViewIfNeeded();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await page.screenshot({ path: path.join(output, 'mobile.png'), fullPage: true });
    await page.locator('#history').getByRole('button', { name: 'Retry history', exact: true }).click();
    await fixture.waitFor();
    assert.equal(await warning.count(), 0);
    assert.equal(await start.isEnabled(), true);
    await fixture.click();
    await page.getByText('Synthetic saved incident', { exact: true }).waitFor();
    const dialog = page.getByRole('dialog');
    await page.getByRole('button', { name: 'Review incident', exact: true }).click();
    await dialog.getByText('Reviewer note and response steps', { exact: true }).click();
    await dialog.getByLabel('Reviewer note (optional)').fill('Keep this unsaved observation across history retries.');
    await dialog.getByRole('button', { name: 'Close incident review', exact: true }).click();
    // Fail the next list read without changing the existing session or database.
    await page.evaluate(() => {
      const getAll = IDBIndex.prototype.getAll;
      window.__failHistoryRead = true;
      IDBIndex.prototype.getAll = function(...args) {
        if (window.__failHistoryRead && this.name === 'scope') throw new DOMException('Injected list-read failure', 'UnknownError');
        return getAll.apply(this, args);
      };
    });
    await page.locator('#history').getByRole('button', { name: 'Refresh history', exact: true }).click();
    await warning.waitFor();
    assert.equal(await fixture.count(), 1, 'A failed refresh keeps available rows without duplication');
    assert.equal(await empty.count(), 0);
    assert.equal(await page.getByText('Synthetic saved incident', { exact: true }).count(), 1);
    await page.evaluate(() => { window.__failHistoryRead = false; });
    await page.locator('#history').getByRole('button', { name: 'Retry history', exact: true }).click();
    await page.locator('#history').getByRole('button', { name: 'Refresh history', exact: true }).waitFor();
    assert.equal(await warning.count(), 0);
    assert.equal(await fixture.count(), 1);
    await page.getByRole('button', { name: 'Review incident', exact: true }).click();
    assert.equal(await dialog.getByLabel('Reviewer note (optional)').inputValue(), 'Keep this unsaved observation across history retries.');
    await dialog.getByRole('button', { name: 'Close incident review', exact: true }).click();
    await page.reload();
    await fixture.waitFor();
    assert.deepEqual(errors, []);
    const result = { browser: browser.version(), crossTabReadTimedOut: true, monitorEnabled: true,
      lateHistoryIgnored: true, retryWithoutReload: true, failureNotReportedAsEmpty: true,
      repeatedRetryKeptSessionAndDraft: true, reloadRestoredHistory: true, pageErrors: errors };
    await fs.writeFile(path.join(output, 'results.json'), JSON.stringify(result, null, 2) + '\n');
    console.log(JSON.stringify(result));
  } finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
