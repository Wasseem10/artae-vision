// Controlled permission delay with real local pose inference and fake cameras.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require(require.resolve('playwright', { paths: [path.resolve(__dirname, '../apps/web')] }));
const url = process.env.ARTAE_TEST_URL || 'http://127.0.0.1:3350/live';
const origin = new URL(url).origin;
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname), 'Local QA only');
const baseline = process.argv.includes('--expect-unbounded');
async function main() {
  const output = path.resolve(__dirname, '../artifacts/camera-startup', baseline ? 'before' : 'after');
  await fs.mkdir(output, { recursive: true });
  const browser = await chromium.launch({ channel: process.env.ARTAE_TEST_BROWSER || 'chrome', headless: true,
    args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader',
      '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  const results = [];
  try {
    for (const mode of baseline ? ['timeout'] : ['timeout', 'cancel']) {
      const context = await browser.newContext({ viewport: { width: 1400, height: 1000 } });
      try {
        await context.route('**/*', route => {
          const target = new URL(route.request().url());
          return target.origin !== origin || target.pathname.startsWith('/api/')
            ? route.fulfill({ status: 503, contentType: 'application/json', body: '{}' }) : route.continue();
        });
        await context.addInitScript(() => {
          const qa = window.__cameraQA = { requests: 0, terminated: 0, late: [], fresh: [], requestedAt: 0, release: null };
          const Native = window.Worker;
          window.Worker = new Proxy(Native, { construct(Target, args) {
            const worker = new Target(...args), stop = worker.terminate.bind(worker);
            worker.terminate = () => { qa.terminated++; stop(); }; return worker;
          } });
          const get = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
          navigator.mediaDevices.getUserMedia = constraints => {
            if (++qa.requests === 1) {
              qa.requestedAt = performance.now();
              return new Promise(resolve => { qa.release = async () => {
                const stream = await get(constraints); qa.late = stream.getTracks(); resolve(stream);
              }; });
            }
            return get(constraints).then(stream => { qa.fresh = stream.getTracks(); return stream; });
          };
        });
        const page = await context.newPage(), errors = [];
        page.on('pageerror', e => errors.push(e.message));
        await page.goto(url);
        await page.getByLabel('2. Connect video').selectOption('webcam');
        const start = page.getByRole('button', { name: 'Start agent', exact: true });
        const stop = page.getByRole('button', { name: 'Stop agent', exact: true });
        await start.click();
        await page.waitForFunction(() => window.__cameraQA.requests === 1, null, { timeout: 60000 });
        if (baseline) {
          await page.waitForTimeout(32000);
          assert.equal(await stop.count(), 1);
          assert.equal(await page.getByRole('alert').filter({ hasText: 'Camera access timed out' }).count(), 0);
          results.push({ mode, stillStartingAfterSeconds: 32 });
          await stop.click();
          continue;
        }
        let elapsedMs;
        if (mode === 'timeout') {
          await page.getByRole('alert').filter({ hasText: 'Camera access timed out' }).waitFor({ timeout: 35000 });
          elapsedMs = await page.evaluate(() => performance.now() - window.__cameraQA.requestedAt);
          assert.ok(elapsedMs >= 29000 && elapsedMs < 35000);
        } else await stop.click();
        await start.waitFor();
        assert.ok(await page.evaluate(() => window.__cameraQA.terminated >= 1));
        assert.equal(await page.evaluate(() => document.querySelector('video:not([controls])').srcObject), null);
        await page.screenshot({ path: path.join(output, `${mode}-desktop.png`), fullPage: true });
        if (mode === 'timeout') {
          await page.setViewportSize({ width: 390, height: 844 });
          await page.getByRole('alert').filter({ hasText: 'Camera access timed out' }).scrollIntoViewIfNeeded();
          await page.screenshot({ path: path.join(output, 'timeout-mobile.png') });
          assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
          await page.setViewportSize({ width: 1400, height: 1000 });
        }
        // Start a fresh camera before the old permission promise resolves.
        await start.click();
        await page.waitForFunction(() => Number(document.body.innerText.match(/(\d+) frames analyzed/)?.[1]) >= 5, null, { timeout: 60000 });
        const before = await page.evaluate(() => Number(document.body.innerText.match(/(\d+) frames analyzed/)?.[1]));
        await page.evaluate(() => window.__cameraQA.release());
        await page.waitForFunction(() => window.__cameraQA.late.length > 0 && window.__cameraQA.late.every(t => t.readyState === 'ended'));
        assert.ok(await page.evaluate(() => window.__cameraQA.fresh.length > 0 && window.__cameraQA.fresh.every(t => t.readyState === 'live' && /fake/i.test(t.label))));
        await page.waitForFunction(n => Number(document.body.innerText.match(/(\d+) frames analyzed/)?.[1]) >= n + 3, before, { timeout: 15000 });
        assert.equal(await page.getByRole('alert').filter({ hasText: 'Camera access timed out' }).count(), 0);
        await stop.click();
        await page.waitForFunction(() => window.__cameraQA.fresh.every(t => t.readyState === 'ended'));
        assert.deepEqual(errors, []);
        results.push({ mode, elapsedMs, passed: true, lateTracksStopped: true, retryContinued: true, browserErrors: errors.length });
      } finally { await context.close(); }
    }
    await fs.writeFile(path.join(output, 'results.json'), JSON.stringify({ browser: browser.version(), baseline, results }, null, 2) + '\n');
    console.log(JSON.stringify(results));
  } finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
