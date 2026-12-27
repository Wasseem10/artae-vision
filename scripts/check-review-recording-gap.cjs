// Local QA with synthetic session intervals and real sample-video playback.
// This verifies review disclosure, not inference or recorded-frame coverage.
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs/promises');
const { chromium } = require(require.resolve('playwright', { paths: [path.resolve(__dirname, '../apps/web')] }));
const url = process.env.ARTAE_TEST_URL || 'http://127.0.0.1:3341/live';
const origin = new URL(url).origin;
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname), 'Local QA only');
async function main() {
  const output = path.resolve(__dirname, '../artifacts/review-recording-gap');
  await fs.mkdir(output, { recursive: true });
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({ viewport: { width: 1400, height: 1000 } });
    await context.route('**/*', route => {
      const target = new URL(route.request().url());
      return target.origin !== origin || target.pathname.startsWith('/api/')
        ? route.fulfill({ status: 503, contentType: 'application/json', body: '{}' }) : route.continue();
    });
    const page = await context.newPage();
    const errors = [];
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
          for (const [id, start, duration] of [['after', 5.03, 3], ['before', 0, 4.96], ['contained', 0, 8], ['missing', 0, 4], ['short', .125, .375], ['minute', 59.9996, .5004], ['invalid', 0, Infinity]]) {
            tx.objectStore('sessions').put({ key: `guest/gap-${id}`, id: `gap-${id}`, scope: 'guest', name: `Gap fixture ${id}`,
              job: 'fall', createdAt: '2026-11-15T12:00:00Z',
              events: [{ id: `event-${id}`, at: id === 'short' ? .25 : 5, title: `Synthetic ${id} incident`, visibility: .8,
                ...(id === 'invalid' ? { actions: ['preserve_evidence'], evidence: { status: 'saved', recording_ids: ['clip-invalid'], start_seconds: 0, end_seconds: 10 } } : {}) }],
              clips: [{ id: `clip-${id}`, start, duration, width: 640, height: 480,
                saved: id === 'invalid', url: `${location.origin}/vision/samples/fall-lateral.mp4` }] });
          }
          tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
        });
      } finally { db.close(); }
    });
    await page.reload();
    const results = [];
    for (const [id, gap] of [['after', 30], ['before', 40], ['contained', 0], ['missing', null]]) {
      await page.locator('#history').getByRole('button').filter({ hasText: `Gap fixture ${id}` }).click();
      await page.getByText(`Synthetic ${id} incident`, { exact: true }).waitFor();
      const review = page.getByRole('button', { name: 'Review footage', exact: true });
      if (gap === null) {
        assert.equal(await review.count(), 0);
        await page.getByText('No recording is available for this event.', { exact: true }).waitFor();
        await page.getByRole('button', { name: 'Review incident', exact: true }).click({ timeout: 3000 });
        const dialog = page.getByRole('dialog');
        await dialog.getByText('No recording is available for this event.', { exact: true }).waitFor();
        assert.equal(await dialog.locator('video').count(), 0, 'Never reuse the previous incident player');
        assert.equal(await dialog.getByRole('link', { name: 'Download evidence segment' }).count(), 0);
        assert.equal(await dialog.getByText(/Playback starts/).count(), 0);
        await dialog.getByText('Reviewer note and response steps', { exact: true }).click();
        await dialog.getByLabel('Reviewer note (optional)').fill('Reviewed without footage; follow-up recorded separately.');
        await dialog.getByRole('button', { name: 'Acknowledge', exact: true }).click();
        await dialog.getByText('Acknowledged. An outcome is still required.', { exact: true }).waitFor();
        await page.setViewportSize({ width: 390, height: 844 });
        assert.equal(await dialog.evaluate(el => el.scrollWidth > el.clientWidth), false);
        await dialog.screenshot({ path: path.join(output, 'missing-mobile.png') });
        await page.setViewportSize({ width: 1400, height: 1000 });
        await dialog.screenshot({ path: path.join(output, 'missing-desktop.png') });
        await dialog.getByRole('button', { name: 'Mark reviewed', exact: true }).click();
        const downloaded = page.waitForEvent('download');
        await dialog.getByRole('button', { name: 'Download incident report', exact: true }).click();
        const reportPath = path.join(output, 'missing-report.html');
        await (await downloaded).saveAs(reportPath);
        const report = await fs.readFile(reportPath, 'utf8');
        assert.ok(report.includes('No matching recording metadata was available'));
        assert.ok(report.includes('Reviewed without footage; follow-up recorded separately.'));
        await page.keyboard.press('Escape');
        await page.reload();
        await page.locator('#history').getByRole('button').filter({ hasText: 'Gap fixture missing' }).click();
        await page.getByText('Synthetic missing incident', { exact: true }).waitFor();
        await page.getByRole('button', { name: 'Review incident', exact: true }).click();
        await dialog.getByText('Review complete. Your saved outcome is reflected in the event log.', { exact: true }).waitFor();
        await dialog.getByText('Reviewer note and response steps', { exact: true }).click();
        assert.equal(await dialog.getByLabel('Reviewer note (optional)').inputValue(), 'Reviewed without footage; follow-up recorded separately.');
        await page.keyboard.press('Escape');
        results.push({ id, missingFootageDisclosed: true, reviewSurvivedReload: true, reportAgrees: true });
        continue;
      }
      await review.click();
      const dialog = page.getByRole('dialog');
      await dialog.waitFor();
      const notice = dialog.getByRole('status').filter({ hasText: 'Nearby recording only.' });
      assert.equal(await notice.count(), gap > 0 ? 1 : 0, `${id}: disclose only a nearby interval`);
      if (gap) {
        assert.ok((await notice.innerText()).includes(`about ${gap} ms gap`));
        assert.equal(await dialog.getByText(/Playback starts up to three seconds/).count(), 0);
      }
      await page.waitForFunction(seek => {
        const video = document.querySelector('video[aria-label="Incident evidence playback"]');
        return video?.readyState >= 2 && video.videoWidth > 0 && !video.error && !video.seeking && Math.abs(video.currentTime - seek) < .15;
      }, id === 'after' ? 0 : 2);
      await page.setViewportSize({ width: 390, height: 844 });
      assert.equal(await dialog.evaluate(el => el.scrollWidth > el.clientWidth), false);
      await dialog.screenshot({ path: path.join(output, `${id}-mobile.png`) });
      await page.setViewportSize({ width: 1400, height: 1000 });
      await dialog.screenshot({ path: path.join(output, `${id}-desktop.png`) });
      // Complete review on mobile as well: actions below the fold must remain reachable.
      await page.setViewportSize({ width: 390, height: 844 });
      await dialog.getByRole('button', { name: 'Mark reviewed', exact: true }).click();
      const downloaded = page.waitForEvent('download');
      await dialog.getByRole('button', { name: 'Download incident report', exact: true }).click();
      const reportPath = path.join(output, `${id}-report.html`);
      await (await downloaded).saveAs(reportPath);
      const report = await fs.readFile(reportPath, 'utf8');
      assert.equal(report.includes('does not contain the event timestamp'), gap > 0);
      if (gap) assert.ok(report.includes(`approximately ${gap} ms`));
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
      results.push({ id, gapMilliseconds: gap, reportAgrees: true, decodedPlayback: true });
    }
    // Subsecond metadata must remain distinguishable in the UI after history reload.
    // These intervals are synthetic; the sample video is not evidence of their frame coverage.
    await page.reload();
    await page.setViewportSize({ width: 390, height: 844 });
    for (const [id, label] of [['short', '0:00.125–0:00.500'], ['minute', '1:00.000–1:00.500']]) {
      await page.locator('#history').getByRole('button').filter({ hasText: `Gap fixture ${id}` }).click();
      const segment = page.getByRole('button', { name: label, exact: true });
      await segment.waitFor();
      await page.getByText('Segment times are approximate offsets from session start (minutes:seconds.milliseconds).', { exact: true }).waitFor();
      await segment.click();
      await page.getByLabel('Recorded footage playback', { exact: true }).waitFor();
      assert.equal(await segment.evaluate(el => el.scrollWidth > el.clientWidth), false);
      await segment.screenshot({ path: path.join(output, `${id}-segment-mobile.png`) });
      if (id === 'short') {
        await page.getByRole('button', { name: 'Review footage', exact: true }).click();
        const dialog = page.getByRole('dialog');
        await dialog.getByText('INCIDENT REVIEW · 0:00.250', { exact: true }).waitFor();
        assert.equal(await dialog.evaluate(el => el.scrollWidth > el.clientWidth), false);
        await dialog.screenshot({ path: path.join(output, 'short-review-mobile.png') });
        await page.setViewportSize({ width: 1400, height: 1000 });
        await dialog.screenshot({ path: path.join(output, 'short-review-desktop.png') });
        await page.keyboard.press('Escape');
        await page.setViewportSize({ width: 390, height: 844 });
      }
      results.push({ id, displayedInterval: label, historyReload: true, playbackOpened: true });
    }
    // IndexedDB can retain nonfinite numbers. Such metadata must not claim that
    // its recording contains every event, even when marked account-saved.
    await page.locator('#history').getByRole('button').filter({ hasText: 'Gap fixture invalid' }).click();
    await page.getByText('Synthetic invalid incident', { exact: true }).waitFor();
    await page.getByText('Agent actions', { exact: true }).click();
    assert.equal(await page.getByText('Account footage available for this event.', { exact: true }).count(), 0);
    assert.equal(await page.getByRole('button', { name: 'Review footage', exact: true }).count(), 0);
    await page.getByRole('button', { name: 'Review incident', exact: true }).click();
    const invalidDialog = page.getByRole('dialog');
    await invalidDialog.getByText('No recording is available for this event.', { exact: true }).waitFor();
    assert.equal(await invalidDialog.locator('video').count(), 0);
    assert.equal(await invalidDialog.getByRole('link', { name: 'Download evidence segment' }).count(), 0);
    assert.equal(await invalidDialog.evaluate(el => el.scrollWidth > el.clientWidth), false);
    await invalidDialog.screenshot({ path: path.join(output, 'invalid-timing-mobile.png') });
    await page.setViewportSize({ width: 1400, height: 1000 });
    await invalidDialog.screenshot({ path: path.join(output, 'invalid-timing-desktop.png') });
    await invalidDialog.getByRole('button', { name: 'Mark reviewed', exact: true }).click();
    const invalidDownload = page.waitForEvent('download');
    await invalidDialog.getByRole('button', { name: 'Download incident report', exact: true }).click();
    const invalidReportPath = path.join(output, 'invalid-timing-report.html');
    await (await invalidDownload).saveAs(invalidReportPath);
    const invalidReport = await fs.readFile(invalidReportPath, 'utf8');
    assert.ok(invalidReport.includes('Recording entries with invalid timing were excluded'));
    assert.ok(invalidReport.includes('No matching clip metadata available'));
    assert.ok(!invalidReport.includes('At least one requested recording was not found'));
    results.push({ id: 'invalid', noIncidentPlayback: true, noAccountCoverageClaim: true, reportExcludesInvalidTiming: true });
    assert.deepEqual(errors, []);
    await fs.writeFile(path.join(output, 'results.json'), JSON.stringify({ browser: browser.version(), results, pageErrors: errors }, null, 2));
    console.log(JSON.stringify({ results, pageErrors: errors.length }));
  } finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
