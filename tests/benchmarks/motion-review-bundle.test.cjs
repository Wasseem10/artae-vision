const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { verifyBundle } = require('../../scripts/experiments/verify-motion-review-bundle.cjs');
const { validatePacket } = require('../../scripts/experiments/compare-motion-reviews.cjs');
const source = path.resolve(__dirname, '../../scripts/experiments');
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const seal = packet => {
  delete packet.packetId;
  packet.packetId = sha(JSON.stringify(packet));
  return packet;
};
function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'artae-review-bundle-'));
  t.after(() => {
    assert.equal(path.dirname(path.resolve(directory)), path.resolve(os.tmpdir()));
    assert.ok(path.basename(directory).startsWith('artae-review-bundle-'));
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const template = fs.readFileSync(path.join(source, 'motion-review.html'));
  const validator = fs.readFileSync(path.join(source, 'motion-review-labels.cjs'));
  const packet = seal({ schemaVersion: 1, templateSha256: sha(template), validatorSha256: sha(validator),
    frames: [0, 1].map(i => ({ key: `synthetic@${i}`, clipId: 'synthetic', observations: [],
      image: `frame-${i}.jpg`, imageSha256: sha(`synthetic image bytes ${i}`) })) });
  packet.frames.forEach((f, i) => fs.writeFileSync(path.join(directory, f.image), `synthetic image bytes ${i}`));
  const write = () => {
    fs.writeFileSync(path.join(directory, 'packet.json'), JSON.stringify(packet, null, 2));
    fs.writeFileSync(path.join(directory, 'index.html'), template.toString()
      .replace('/*REVIEW_VALIDATOR*/', validator.toString())
      .replace('/*REVIEW_PACKET*/ null', JSON.stringify(packet).replace(/</g, '\\u003c')));
  };
  write();
  return { directory, packet, write };
}

test('checks exact bytes and embedded bindings without claiming labels or image decoding', t => {
  const { directory, packet } = fixture(t), snapshot = structuredClone(packet);
  const result = verifyBundle(directory, packet);
  assert.equal(result.imagesVerified, 2);
  assert.equal(result.clips, 1);
  assert.equal(result.labelsVerified, false);
  assert.equal(result.adjudicated, false);
  assert.equal(result.newInference, false);
  assert.equal(result.promoted, false);
  assert.deepEqual(packet, snapshot);
  assert.equal(result.images[0].sha256, packet.frames[0].imageSha256);
  assert.match(result.limitations.join(' '), /image decoding/);
});

test('rejects swapped or modified images despite a valid packet manifest', t => {
  for (const mode of ['swapped', 'modified']) {
    const { directory, packet } = fixture(t);
    const first = path.join(directory, packet.frames[0].image);
    fs.writeFileSync(first, mode === 'swapped'
      ? fs.readFileSync(path.join(directory, packet.frames[1].image)) : 'modified bytes');
    assert.doesNotThrow(() => validatePacket(packet), 'Manifest-only validation cannot see changed image bytes');
    assert.throws(() => verifyBundle(directory, packet), /Image digest mismatch/);
  }
});

test('rejects an incomplete bundle or non-file image', t => {
  for (const name of ['packet.json', 'index.html', 'frame-0.jpg']) {
    const { directory, packet } = fixture(t);
    fs.unlinkSync(path.join(directory, name));
    assert.throws(() => verifyBundle(directory, packet), /ENOENT/);
  }
  const { directory, packet } = fixture(t);
  fs.unlinkSync(path.join(directory, 'frame-0.jpg'));
  fs.mkdirSync(path.join(directory, 'frame-0.jpg'));
  assert.throws(() => verifyBundle(directory, packet), /regular local file/);
});

test('rejects modified manifests even when the bundle has a newly recomputed digest', t => {
  const { directory, packet } = fixture(t);
  const changed = structuredClone(packet);
  changed.frames[0].clipId = 'other-source'; seal(changed);
  fs.writeFileSync(path.join(directory, 'packet.json'), JSON.stringify(changed));
  assert.throws(() => verifyBundle(directory, packet), /trusted packet/);
});

test('rejects image traversal, external names, alternate separators and duplicate filenames', t => {
  for (const name of ['../frame-0.jpg', '..\\frame-0.jpg', '/frame-0.jpg', 'C:\\frame-0.jpg',
    'https://example.com/frame-0.jpg', 'frame-0.jpg:stream', 'frame-1.jpg']) {
    const { directory, packet, write } = fixture(t);
    packet.frames[0].image = name;
    if (name === 'frame-1.jpg') packet.frames[0].imageSha256 = packet.frames[1].imageSha256;
    seal(packet); write();
    assert.throws(() => verifyBundle(directory, packet), /Invalid image filename|Duplicate image filename/);
  }
});

test('rejects linked images instead of reading bytes outside the bundle', t => {
  const { directory, packet } = fixture(t);
  const link = path.join(directory, 'frame-0.jpg');
  fs.unlinkSync(link);
  try { fs.symlinkSync(path.join(directory, 'frame-1.jpg'), link, 'file'); }
  catch (error) {
    if (process.platform === 'win32' && error.code === 'EPERM') { t.skip('Windows symlink privilege unavailable'); return; }
    throw error;
  }
  assert.throws(() => verifyBundle(directory, packet), /regular local file/);
});

test('rejects changed page code or embedded observations and mismatched source pins', t => {
  for (const mode of ['extra-code', 'embedded-packet', 'template-pin', 'validator-pin']) {
    const { directory, packet, write } = fixture(t);
    const page = path.join(directory, 'index.html');
    if (mode === 'extra-code') fs.appendFileSync(page, '<script>changed()</script>');
    else if (mode === 'embedded-packet') fs.writeFileSync(page, fs.readFileSync(page, 'utf8').replace('synthetic@0', 'different@0'));
    else { packet[mode === 'template-pin' ? 'templateSha256' : 'validatorSha256'] = '0'.repeat(64); seal(packet); write(); }
    assert.throws(() => verifyBundle(directory, packet), /Review (page|template|validator) differs/);
  }
});

test('CLI returns nonzero and writes no report when the bundle does not match the frozen packet', t => {
  const { directory } = fixture(t), output = path.join(directory, 'result.json');
  const result = spawnSync(process.execPath, [path.join(source, 'verify-motion-review-bundle.cjs'), directory, output], { encoding: 'utf8' });
  assert.notEqual(result.status, 0);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /trusted packet/);
  assert.equal(fs.existsSync(output), false);
});
