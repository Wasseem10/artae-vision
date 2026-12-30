// Review UI regression checks use synthetic labels, never benchmark annotations.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const { chromium } = require(process.env.ARTAE_PLAYWRIGHT_PATH || require.resolve('playwright', { paths: [path.resolve(__dirname, '../apps/web')] }));
const root = path.resolve(__dirname, '..');
async function main() {
  const template = await fs.readFile(path.join(__dirname, 'templates/ursul-review.html'), 'utf8');
  const packet = { schemaVersion: 1, packetId: 'synthetic-test-only', clips: [0, 1].map(c => ({ id: `clip-0${c}`, frames: [0, 1, 2].map(i => ({ index: i, pts: i + 1, timeBase: '1/30', ptsSeconds: (i + 1) / 30, file: `clip-0${c}-frame-00${i}.jpg` })) })) };
  const output = path.join(root, 'artifacts/ursul-review-browser-check');
  await fs.mkdir(output, { recursive: true });
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=', 'base64');
  const realRoot = process.argv[2] ? path.resolve(process.argv[2]) : null;
  const server = http.createServer(async (req, res) => {
    try {
      const name = new URL(req.url, 'http://localhost').pathname;
      if (name === '/') { res.setHeader('Content-Type', 'text/html'); return res.end(template.replace('__PACKET_JSON__', JSON.stringify(packet))); }
      if (/^\/clip-0[01]-frame-00[012]\.jpg$/.test(name)) { res.setHeader('Content-Type', 'image/png'); return res.end(png); }
      if (realRoot && /^\/real\/(index\.html|clip-\d{2}-frame-\d{3}\.jpg)$/.test(name)) {
        res.setHeader('Content-Type', name.endsWith('.html') ? 'text/html' : 'image/jpeg');
        return res.end(await fs.readFile(path.join(realRoot, path.basename(name))));
      }
      res.writeHead(404); res.end();
    } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  let browser;
  try {
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({ viewport: { width: 1400, height: 1000 } });
    await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    const page = await context.newPage(), errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const ready = () => page.waitForFunction(() => document.querySelector('#loadStatus').textContent === 'Frame loaded');
    await page.goto(origin); await ready();
    assert.match(await page.locator('#clock').innerText(), /PTS 0.033333 s/);
    assert.equal(await page.locator('#start').isDisabled(), true);
    await page.locator('#label').selectOption('fall');
    await page.locator('#start').click();
    await page.locator('#export').click();
    assert.match(await page.locator('#status').innerText(), /both interval boundaries/);
    // A delayed selection must not let the previous frame acquire a new annotation.
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    await page.route('**/clip-00-frame-001.jpg', async route => { await gate; await route.continue(); });
    await page.locator('#next').click();
    assert.equal(await page.locator('#end').isDisabled(), true);
    assert.equal(await page.locator('#frame').isVisible(), false);
    release(); await ready();
    // A late image from a previous clip must not replace the currently selected one.
    let staleRelease;
    const staleGate = new Promise(resolve => { staleRelease = resolve; });
    await page.route('**/clip-00-frame-002.jpg', async route => { await staleGate; await route.continue(); });
    await page.locator('#next').click();
    await page.locator('#clip').selectOption('1'); await ready();
    staleRelease();
    await page.waitForLoadState('networkidle');
    await page.waitForFunction(() => document.querySelector('#frame').alt === 'Clip 2, frame 0');
    await page.unroute('**/clip-00-frame-002.jpg');
    await page.locator('#clip').selectOption('0'); await ready();
    await page.locator('#next').click(); await ready();
    await page.locator('#end').click();
    await page.locator('#coverage').selectOption('truncated');
    await page.locator('#people').fill('2');
    await page.locator('#notes').fill('Synthetic regression note, not a real label.');
    await page.locator('#clip').selectOption('1'); await ready();
    assert.equal(await page.locator('#label').inputValue(), 'unreviewed');
    await page.locator('#clip').selectOption('0'); await ready();
    assert.match(await page.locator('#interval').innerText(), /Start: 0 · End: 1/);
    const downloadPromise = page.waitForEvent('download'); await page.locator('#export').click();
    const downloaded = await downloadPromise;
    const draft = JSON.parse(await fs.readFile(await downloaded.path(), 'utf8'));
    assert.equal(draft.labelsVerified, false); assert.equal(draft.packetId, packet.packetId);
    assert.equal(draft.reviews[0].maximumPeople, 2); assert.equal(draft.reviews[1].label, 'unreviewed');
    const restore = async value => { await page.locator('#importFile').setInputFiles({ name: 'draft.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(value)) }); };
    for (const mutate of [d => { d.packetId = 'other-packet'; }, d => { d.labelsVerified = true; },
      d => { d.reviews[0].startFrame = 3; }, d => { d.reviews[0].endFrame = 0; d.reviews[0].startFrame = 1; },
      d => { d.reviews[0].maximumPeople = -1; }, d => { d.reviews[1] = d.reviews[0]; }]) {
      const bad = structuredClone(draft); mutate(bad); await restore(bad);
      await page.waitForFunction(() => document.querySelector('#status').textContent.startsWith('Cannot restore:'));
      assert.equal(await page.locator('#notes').inputValue(), draft.reviews[0].notes);
    }
    await page.reload(); await ready(); await restore(draft);
    await page.waitForFunction(() => document.querySelector('#status').textContent.startsWith('Draft restored.'));
    assert.match(await page.locator('#interval').innerText(), /Start: 0 · End: 1/);
    await page.route('**/clip-00-frame-002.jpg', route => route.abort());
    await page.locator('#scrub').fill('2');
    await page.waitForFunction(() => document.querySelector('#loadStatus').textContent.startsWith('Frame unavailable.'));
    assert.equal(await page.locator('#start').isDisabled(), true);
    assert.equal(await page.locator('#frame').isVisible(), false);
    await page.locator('#label').selectOption('nonfall');
    assert.match(await page.locator('#interval').innerText(), /Start: unset · End: unset/);
    // Inspect real frames only if a generated local packet is supplied.
    if (realRoot) {
      await page.goto(`${origin}/real/index.html`); await ready();
      assert.equal(await page.locator('#clip option').count(), 43);
      assert.equal(await page.locator('#label').inputValue(), 'unreviewed');
      await page.screenshot({ path: path.join(output, 'desktop.png'), fullPage: true });
      await page.setViewportSize({ width: 390, height: 844 });
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await page.screenshot({ path: path.join(output, 'mobile.png'), fullPage: true });
    }
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ passed: true, draftRoundTrip: true, invalidImportsRejected: 6, loadingAndMissingFramesBlocked: true, realPacketVisualCheck: !!realRoot, labelsVerified: false }));
  } finally { if (browser) await browser.close(); await new Promise(resolve => server.close(resolve)); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
