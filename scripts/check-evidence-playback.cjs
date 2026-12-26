// Local production-build QA: real detection/recording plus corrupt bytes,
// a missing HTTP recording, and a held media response. No production API calls.
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs/promises');
const { chromium } = require(require.resolve('playwright', { paths: [path.resolve(__dirname, '../apps/web')] }));
const url = process.env.ARTAE_TEST_URL || 'http://127.0.0.1:3320/live';
const origin = new URL(url).origin;
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname), 'Local QA only');

async function main() {
  const fixture = await fs.readFile(path.resolve(__dirname, '../apps/web/public/vision/samples/fall-lateral.mp4'));
  const output = path.resolve(__dirname, '../artifacts/evidence-playback');
  await fs.mkdir(output, { recursive: true });
  const browser = await chromium.launch({ channel: process.env.ARTAE_TEST_BROWSER || 'chrome', headless: true,
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
  let releaseSlow;
  const slowGate = new Promise((resolve) => { releaseSlow = resolve; });
  let networkRequests = 0, slowRequests = 0;
  const serveVideo = async (route) => {
    const headers = { 'accept-ranges': 'bytes' };
    const range = route.request().headers().range;
    if (!range) return route.fulfill({ status: 200, contentType: 'video/mp4', headers, body: fixture });
    const match = /^bytes=(\d+)-(\d*)$/.exec(range);
    assert.ok(match, 'Unexpected test range');
    const start = Number(match[1]);
    const end = match[2] ? Math.min(Number(match[2]), fixture.length - 1) : fixture.length - 1;
    assert.ok(start >= 0 && start <= end, 'Invalid test range');
    await route.fulfill({ status: 206, contentType: 'video/mp4',
      headers: { ...headers, 'content-range': `bytes ${start}-${end}/${fixture.length}` },
      body: fixture.subarray(start, end + 1) });
  };
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } });
    await context.route('**/*', async (route) => {
      const request = new URL(route.request().url());
      if (request.pathname === '/__playback-test/network.mp4') {
        networkRequests++;
        if (networkRequests === 1) await route.fulfill({ status: 404, body: 'Missing test recording' });
        else await serveVideo(route);
      } else if (request.pathname === '/__playback-test/slow.mp4') {
        slowRequests++;
        if (slowRequests === 1) {
          await slowGate;
          // The original request may be cancelled when Retry removes its player.
          await route.fulfill({ status: 404, body: 'Late failed response' }).catch(() => {});
        } else await serveVideo(route);
      } else if (request.origin !== origin || request.pathname.startsWith('/api/v1/')) {
        await route.fulfill({ status: 503, contentType: 'application/json', body: '{"detail":"Local QA only"}' });
      } else await route.continue();
    });
    await context.addInitScript(() => {
      // Hold the next database-open success callback before a review can write.
      // This makes slow device storage deterministic without changing its bytes.
      const openDatabase = indexedDB.open.bind(indexedDB);
      window.__reviewSaveQA = { holdNextOpen: false, held: false, release: null };
      indexedDB.open = (...args) => {
        const request = openDatabase(...args);
        if (window.__reviewSaveQA.holdNextOpen) {
          window.__reviewSaveQA.holdNextOpen = false;
          Object.defineProperty(request, 'onsuccess', { configurable: true, set(callback) {
            request.addEventListener('success', event => {
              window.__reviewSaveQA.held = true;
              window.__reviewSaveQA.release = () => callback.call(request, event);
            }, { once: true });
          } });
        }
        return request;
      };
      // Expose a controlled metadata-only/unfinished-seek state on one player.
      // Native media still decodes underneath; this is not a network bandwidth test.
      window.__holdEvidenceFrame = false;
      document.addEventListener('loadedmetadata', event => {
        const video = event.target;
        if (!window.__holdEvidenceFrame || video.getAttribute?.('aria-label') !== 'Incident evidence playback') return;
        window.__holdEvidenceFrame = false;
        window.__heldEvidence = video;
        Object.defineProperty(video, 'readyState', { configurable: true, get: () => 1 });
        Object.defineProperty(video, 'seeking', { configurable: true, get: () => true });
      }, true);
      const create = URL.createObjectURL.bind(URL);
      window.__playbackFault = 'none';
      URL.createObjectURL = (blob) => {
        if (blob.type.startsWith('video/') && window.__playbackFault !== 'none') {
          const mode = window.__playbackFault;
          window.__playbackFault = 'none';
          if (mode === 'corrupt') return create(new Blob(['Invalid recording bytes'], { type: 'video/webm' }));
          return `${location.origin}/__playback-test/${mode}.mp4`;
        }
        return create(blob);
      };
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.goto(url);
    await page.getByRole('button', { name: 'Start agent', exact: true }).click();
    await page.getByText('Analyzing real video', { exact: true }).waitFor({ timeout: 60000 });
    await page.getByRole('button', { name: 'Review footage', exact: true }).first().waitFor({ timeout: 30000 });
    await page.getByRole('button', { name: 'Start agent', exact: true }).waitFor({ timeout: 30000 });
    const footage = page.getByRole('heading', { name: 'Recorded footage', exact: true }).locator('..');
    const clip = footage.getByRole('button').filter({ hasText: /^\d+:\d+(?:\.\d{3})?–/ }).first();
    await clip.waitFor();
    const ready = async (label, seek) => {
      try { await page.waitForFunction(({ label, seek }) => {
      const video = document.querySelector(`video[aria-label="${label}"]`);
      return video?.readyState >= 2 && video.videoWidth > 0 && !video.error && !video.seeking &&
        (seek === null || Math.abs(video.currentTime - seek) < 0.15);
      }, { label, seek }, { timeout: 15000 }); }
      catch (error) {
        console.error('PLAYBACK_DIAGNOSTIC', JSON.stringify(await page.evaluate(() =>
          [...document.querySelectorAll('video[controls]')].map((video) => ({ label: video.getAttribute('aria-label'),
            src: video.getAttribute('src'), readyState: video.readyState, time: video.currentTime,
            duration: video.duration, error: video.error?.code,
            seekable: [...Array(video.seekable.length)].map((_, index) => [video.seekable.start(index), video.seekable.end(index)]) })))), 'expectedSeek', seek,
        'requests', networkRequests, slowRequests);
        throw error;
      }
    };

    await page.evaluate(() => { window.__playbackFault = 'corrupt'; });
    await clip.click();
    await footage.getByRole('alert').filter({ hasText: 'cannot be decoded' }).waitFor();
    await footage.getByRole('button', { name: 'Retry playback', exact: true }).click();
    await footage.getByRole('alert').filter({ hasText: 'cannot be decoded' }).waitFor();
    // A retry cannot repair corrupt bytes. Selecting healthy saved footage can.
    await clip.click();
    await ready('Recorded footage playback', 0);
    assert.equal(await footage.getByRole('button', { name: 'Retry playback', exact: true }).count(), 0);
    console.log('CORRUPT_BYTES_OK: explicit error, failed retry stays honest, selecting healthy footage recovers');
    await page.evaluate(async () => {
      window.__playingPreview = document.querySelector('video[aria-label="Recorded footage playback"]');
      await window.__playingPreview.play();
    });

    const expectedSeek = await page.evaluate(async () => {
      const db = await new Promise((resolve, reject) => {
        const open = indexedDB.open('artae-browser-sessions', 2);
        open.onsuccess = () => resolve(open.result); open.onerror = () => reject(open.error);
      });
      try {
        const sessions = await new Promise((resolve, reject) => {
          const read = db.transaction('sessions').objectStore('sessions').getAll();
          read.onsuccess = () => resolve(read.result); read.onerror = () => reject(read.error);
        });
        const session = sessions.find((row) => row.events.length && row.clips.length);
        const event = session.events[0];
        const clip = session.clips.find((row) => row.start <= event.at && row.start + row.duration >= event.at);
        if (!clip) throw new Error('Fixture incident must be inside one recorded segment');
        return Math.max(0, event.at - 3 - clip.start);
      } finally { db.close(); }
    });
    await page.evaluate(() => { window.__playbackFault = 'network'; });
    await page.getByRole('button', { name: 'Review footage', exact: true }).first().click();
    const dialog = page.getByRole('dialog');
    assert.equal(await page.evaluate(() => window.__playingPreview.paused), true,
      'Opening incident playback must pause the removed recorded-footage player');
    await dialog.getByRole('alert').filter({ hasText: /recording.*(unavailable|downloaded)/ }).waitFor();
    await page.getByText('Reviewer note and response steps', { exact: true }).click();
    const note = page.getByLabel('Reviewer note (optional)');
    await note.fill('Draft retained through a recording load failure and retry.');
    assert.equal(networkRequests, 1, 'No automatic media retry loop');
    const retry = dialog.getByRole('button', { name: 'Retry playback', exact: true });
    await retry.focus(); await retry.press('Enter');
    await ready('Incident evidence playback', expectedSeek);
    assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('video[aria-label="Incident evidence playback"]')), true,
      'Keyboard retry must return focus to the replacement native player');
    assert.ok(networkRequests >= 2, 'Manual retry must fetch the recording again');
    assert.equal(await dialog.getByRole('alert').count(), 0);
    assert.equal(await note.inputValue(), 'Draft retained through a recording load failure and retry.');
    console.log('NETWORK_RETRY_OK: native missing-media error, keyboard retry, incident seek and draft preserved');

    // Control post-load media state, not network bandwidth. Native decoding stays
    // underneath these per-element getters; Retry must replace the affected node.
    const holdPlayback = async (seeking) => page.evaluate(seeking => {
      const video = document.querySelector('video[aria-label="Incident evidence playback"]');
      video.pause();
      window.__stalledPlayer = video;
      Object.defineProperty(video, 'readyState', { configurable: true, get: () => 1 });
      Object.defineProperty(video, 'seeking', { configurable: true, get: () => seeking });
      Object.defineProperty(video, 'paused', { configurable: true, get: () => seeking });
      video.dispatchEvent(new Event(seeking ? 'seeking' : 'waiting'));
    }, seeking);
    await holdPlayback(false);
    if (process.argv.includes('--expect-unbounded-rebuffer')) {
      await page.waitForTimeout(16500);
      assert.equal(await dialog.getByRole('alert').count(), 0);
      assert.equal(await retry.count(), 0);
      console.log('BASELINE: post-load waiting remains without an application timeout after 16.5 seconds');
      return;
    }
    await dialog.getByRole('status').filter({ hasText: 'Buffering recording' }).waitFor();
    // Repeated waiting signals must not postpone the first deadline.
    await page.waitForTimeout(8000);
    await page.evaluate(() => window.__stalledPlayer.dispatchEvent(new Event('waiting')));
    await dialog.getByRole('alert').filter({ hasText: 'stopped responding' }).waitFor({ timeout: 10000 });
    assert.equal(await note.inputValue(), 'Draft retained through a recording load failure and retry.');
    await dialog.screenshot({ path: path.join(output, 'rebuffer-timeout-desktop.png') });
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await dialog.evaluate(el => el.scrollWidth > el.clientWidth + 1), false);
    await dialog.screenshot({ path: path.join(output, 'rebuffer-timeout-mobile.png') });
    await retry.click();
    await ready('Incident evidence playback', expectedSeek);
    await page.evaluate(() => window.__stalledPlayer.dispatchEvent(new Event('waiting')));
    assert.equal(await dialog.getByRole('status').filter({ hasText: 'Buffering recording' }).count(), 0);
    await page.setViewportSize({ width: 1440, height: 1000 });

    // Seeking can stall even when the native player is paused.
    await holdPlayback(true);
    await dialog.getByRole('status').filter({ hasText: 'Seeking in recording' }).waitFor();
    await dialog.getByRole('alert').filter({ hasText: 'stopped responding' }).waitFor({ timeout: 20000 });
    await retry.click();
    await ready('Incident evidence playback', expectedSeek);

    // A short wait can recover, and intentional pause must cancel its deadline.
    await holdPlayback(false);
    await page.evaluate(() => {
      const video = window.__stalledPlayer;
      delete video.readyState; delete video.seeking; delete video.paused;
      video.dispatchEvent(new Event('canplay'));
    });
    assert.equal(await dialog.getByRole('status').filter({ hasText: 'Buffering recording' }).count(), 0);
    await holdPlayback(false);
    await page.evaluate(() => {
      const video = window.__stalledPlayer;
      delete video.readyState; delete video.seeking; delete video.paused;
      video.dispatchEvent(new Event('pause'));
    });
    await page.waitForTimeout(16500);
    assert.equal(await dialog.getByRole('alert').count(), 0, 'Ordinary pause must not time out');
    assert.equal(await retry.count(), 0);
    assert.equal(await note.inputValue(), 'Draft retained through a recording load failure and retry.');
    console.log('POST_LOAD_WAIT_OK: stalled playback and paused seek time out; retry, recovery and intentional pause preserve notes');

    await dialog.press('Escape');
    await page.evaluate(() => { window.__holdEvidenceFrame = true; });
    await page.getByRole('button', { name: 'Review footage', exact: true }).first().click();
    await page.waitForFunction(() => window.__heldEvidence?.readyState === 1 && window.__heldEvidence.seeking);
    await dialog.getByRole('status').filter({ hasText: 'Loading recording…' }).waitFor({ timeout: 3000 });
    await dialog.getByRole('alert').filter({ hasText: 'taking too long' }).waitFor({ timeout: 20000 });
    await dialog.screenshot({ path: path.join(output, 'metadata-only-timeout.png') });
    await dialog.getByRole('button', { name: 'Retry playback', exact: true }).click();
    await ready('Incident evidence playback', expectedSeek);
    assert.equal(await dialog.getByRole('status').filter({ hasText: 'Loading recording…' }).count(), 0);
    assert.equal(await dialog.getByRole('alert').count(), 0);
    assert.equal(await note.inputValue(), 'Draft retained through a recording load failure and retry.');
    console.log('METADATA_ONLY_OK: metadata does not dismiss loading; deadline, retry, incident seek and draft preserved');

    await dialog.press('Escape');
    await page.evaluate(() => { window.__playbackFault = 'slow'; });
    await page.getByRole('button', { name: 'Review footage', exact: true }).first().click();
    await dialog.getByRole('status').filter({ hasText: 'Loading recording…' }).waitFor();
    await dialog.getByRole('alert').filter({ hasText: 'taking too long' }).waitFor({ timeout: 20000 });
    assert.equal(slowRequests, 1);
    await dialog.screenshot({ path: path.join(output, 'desktop-timeout.png') });
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false);
    assert.equal(await dialog.evaluate((element) => element.scrollWidth > element.clientWidth + 1), false);
    await dialog.screenshot({ path: path.join(output, 'mobile-timeout.png') });
    await page.evaluate(() => { window.__previousPlayer = document.querySelector('video[aria-label="Incident evidence playback"]'); });
    await dialog.getByRole('button', { name: 'Retry playback', exact: true }).click();
    await ready('Incident evidence playback', expectedSeek);
    releaseSlow();
    await page.evaluate(async () => {
      window.__previousPlayer.dispatchEvent(new Event('error'));
      await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    });
    assert.equal(await dialog.getByRole('alert').count(), 0, 'Late errors must not replace the new attempt');
    assert.equal(await note.inputValue(), 'Draft retained through a recording load failure and retry.');
    await page.evaluate(() => { window.__reviewSaveQA.holdNextOpen = true; });
    await page.getByRole('button', { name: 'Mark reviewed', exact: true }).click();
    await page.waitForFunction(() => window.__reviewSaveQA.held);
    const log = page.getByRole('complementary');
    await log.getByText('Saving review…', { exact: true }).first().waitFor();
    await dialog.getByRole('status').filter({ hasText: 'Saving review…' }).waitFor();
    assert.equal(await page.getByText('Closed · reviewed', { exact: true }).count(), 0,
      'Do not display a completed review before the device save commits');
    assert.equal(await page.getByText('Review saved on this device', { exact: true }).count(), 0);
    assert.equal(await page.getByRole('button', { name: 'Download incident report', exact: true }).count(), 0);
    await dialog.screenshot({ path: path.join(output, 'pending-review-save.png') });
    await page.evaluate(() => window.__reviewSaveQA.release());
    await page.getByText('Closed · reviewed', { exact: true }).waitFor();
    await page.getByText('Review saved on this device', { exact: true }).waitFor();
    await dialog.press('Escape');
    await page.reload();
    await page.getByRole('button').filter({ hasText: 'Sample: fall-lateral' }).first().click();
    await page.getByRole('button', { name: 'Review footage', exact: true }).first().click();
    await ready('Incident evidence playback', expectedSeek);
    assert.equal(await note.inputValue(), 'Draft retained through a recording load failure and retry.');
    assert.deepEqual(errors, []);
    const results = { timeoutRecovery: true, metadataOnlyRecovery: true, simulatedMetadataOnlyState: true,
      postLoadWaitRecovery: true, pausedSeekRecovery: true, shortWaitRecovery: true, intentionalPauseSafe: true,
      simulatedPostLoadMediaState: true,
      delayedReviewSave: true, noPrematureCompletion: true,
      staleErrorIgnored: true, reviewSurvivedReload: true, mobileWidth: 390, networkRequests, slowRequests,
      runtimeErrors: errors.length, browserVersion: browser.version() };
    await fs.writeFile(path.join(output, 'results.json'), JSON.stringify(results, null, 2) + '\n');
    console.log(JSON.stringify(results));
    await context.close();
  } finally { releaseSlow(); await browser.close(); }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
