// Local QA: a real IndexedDB transaction holds the write lock for a synthetic review.
// This is contention simulation, not a disk-failure or durability test.
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs/promises');
const { chromium } = require(require.resolve('playwright', { paths: [path.resolve(__dirname, '../apps/web')] }));
const url = process.env.ARTAE_TEST_URL || 'http://127.0.0.1:3350/live';
const origin = new URL(url).origin;
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname), 'Local QA only');

async function main() {
  const output = path.resolve(__dirname, '../artifacts/storage-write-timeout');
  await fs.mkdir(output, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 1400, height: 1000 } });
    await context.route('**/*', route => {
      const target = new URL(route.request().url());
      return target.origin !== origin || target.pathname.startsWith('/api/')
        ? route.fulfill({ status: 503, contentType: 'application/json', body: '{}' }) : route.continue();
    });
    const page = await context.newPage(), errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(url);
    await page.getByRole('button', { name: 'Start agent', exact: true }).waitFor();
    await page.evaluate(async () => {
      const db = await new Promise((resolve, reject) => {
        const open = indexedDB.open('artae-browser-sessions', 2);
        open.onsuccess = () => resolve(open.result); open.onerror = () => reject(open.error);
      });
      try {
        await new Promise((resolve, reject) => {
          const tx = db.transaction('sessions', 'readwrite');
          tx.objectStore('sessions').put({ key: 'guest/write-fixture', id: 'write-fixture', scope: 'guest',
            name: 'Write timeout fixture', job: 'fall', createdAt: '2026-12-24T12:00:00Z', clips: [],
            events: [{ id: 'write-event', at: 5, title: 'Synthetic queued review', visibility: .8 }] });
          tx.oncomplete = resolve; tx.onabort = () => reject(tx.error);
        });
      } finally { db.close(); }
    });
    await page.reload();
    const openReview = async () => {
      await page.locator('#history').getByRole('button').filter({ hasText: 'Write timeout fixture' }).click();
      await page.getByRole('button', { name: 'Review incident', exact: true }).click();
    };
    await openReview();
    const dialog = page.getByRole('dialog');
    await dialog.getByText('Reviewer note and response steps', { exact: true }).click();
    const note = dialog.getByLabel('Reviewer note (optional)');
    await note.fill('Retain this draft while another transaction holds the write lock.');
    await page.evaluate(async () => {
      const db = await new Promise((resolve, reject) => {
        const open = indexedDB.open('artae-browser-sessions', 2);
        open.onsuccess = () => resolve(open.result); open.onerror = () => reject(open.error);
      });
      const tx = db.transaction(['sessions', 'clips'], 'readwrite');
      window.__writeLock = { held: true, finished: false };
      tx.oncomplete = tx.onabort = () => { window.__writeLock.finished = true; db.close(); };
      const keepAlive = () => {
        const request = tx.objectStore('sessions').getKey('guest/write-fixture');
        request.onsuccess = () => { if (window.__writeLock.held) keepAlive(); };
      };
      keepAlive();
    });
    await dialog.getByRole('button', { name: 'Mark reviewed', exact: true }).click();
    await dialog.getByRole('status').filter({ hasText: 'Saving review…' }).waitFor();
    if (process.argv.includes('--expect-unbounded-write')) {
      await page.waitForTimeout(16500);
      assert.equal(await dialog.getByRole('alert').count(), 0);
      assert.equal(await dialog.getByRole('button', { name: 'Mark reviewed', exact: true }).isEnabled(), false);
      console.log('BASELINE: queued review remains saving after 16.5 seconds with no deadline');
      return;
    }
    const alert = dialog.getByRole('alert').filter({ hasText: 'Browser storage did not confirm this save' });
    await alert.waitFor({ timeout: 20000 });
    assert.equal(await note.inputValue(), 'Retain this draft while another transaction holds the write lock.');
    assert.equal(await dialog.getByRole('button', { name: 'Mark reviewed', exact: true }).isEnabled(), true);
    assert.equal(await page.getByText('Closed · reviewed', { exact: true }).count(), 0);
    await page.evaluate(() => { window.__writeLock.held = false; });
    await page.waitForFunction(() => window.__writeLock.finished);
    const stored = await page.evaluate(async () => {
      const db = await new Promise((resolve, reject) => {
        const open = indexedDB.open('artae-browser-sessions', 2);
        open.onsuccess = () => resolve(open.result); open.onerror = () => reject(open.error);
      });
      try {
        return await new Promise((resolve, reject) => {
          const request = db.transaction('sessions').objectStore('sessions').get('guest/write-fixture');
          request.onsuccess = () => resolve(request.result.events[0].review ?? null);
          request.onerror = () => reject(request.error);
        });
      } finally { db.close(); }
    });
    assert.equal(stored, null, 'An aborted queued write cannot commit when the lock is released');
    await dialog.screenshot({ path: path.join(output, 'desktop.png') });
    await page.setViewportSize({ width: 390, height: 844 });
    await alert.scrollIntoViewIfNeeded();
    assert.equal(await dialog.evaluate(el => el.scrollWidth > el.clientWidth), false);
    await dialog.screenshot({ path: path.join(output, 'mobile.png') });
    await dialog.getByRole('button', { name: 'Mark reviewed', exact: true }).click();
    await page.getByText('Closed · reviewed', { exact: true }).waitFor();
    await page.reload();
    await openReview();
    await dialog.getByText('Review complete. Your saved outcome is reflected in the event log.', { exact: true }).waitFor();
    await dialog.getByText('Reviewer note and response steps', { exact: true }).click();
    assert.equal(await note.inputValue(), 'Retain this draft while another transaction holds the write lock.');
    assert.deepEqual(errors, []);
    const result = { browser: browser.version(), queuedWriteTimedOut: true, abandonedWriteNotCommitted: true,
      draftRetained: true, retrySurvivedReload: true, pageErrors: errors };
    await fs.writeFile(path.join(output, 'results.json'), JSON.stringify(result, null, 2));
    console.log(JSON.stringify(result));
  } finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
