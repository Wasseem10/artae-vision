// Verify a transferred local packet against the repository's frozen manifest.
// This checks bytes and bindings, never the correctness of person labels.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { validatePacket } = require('./compare-motion-reviews.cjs');
const sha = bytes => crypto.createHash('sha256').update(bytes).digest('hex');
const root = path.resolve(__dirname, '../..');

function verifyBundle(directory, expected) {
  validatePacket(expected);
  const read = name => {
    const filename = path.join(directory, name);
    assert.ok(fs.lstatSync(filename).isFile(), `Expected a regular local file: ${name}`);
    return fs.readFileSync(filename);
  };
  const packet = JSON.parse(read('packet.json'));
  validatePacket(packet);
  assert.equal(packet.packetId, expected.packetId, 'Bundle differs from the trusted packet');
  const template = fs.readFileSync(path.join(__dirname, 'motion-review.html'));
  const validator = fs.readFileSync(path.join(__dirname, 'motion-review-labels.cjs'));
  assert.equal(sha(template), expected.templateSha256, 'Review template differs from its pinned source');
  assert.equal(sha(validator), expected.validatorSha256, 'Review validator differs from its pinned source');
  const names = new Set();
  const images = expected.frames.map(frame => {
    // Only the builder's flat image names are valid. Never follow paths or links
    // supplied by a packet, including Windows paths on a Unix verifier.
    assert.ok(typeof frame.image === 'string' && /^frame-[0-9]+\.jpg$/.test(frame.image), 'Invalid image filename');
    assert.ok(!names.has(frame.image), 'Duplicate image filename');
    names.add(frame.image);
    assert.match(frame.imageSha256, /^[0-9a-f]{64}$/, 'Invalid image digest');
    const actual = sha(read(frame.image));
    assert.equal(actual, frame.imageSha256, `Image digest mismatch: ${frame.image}`);
    return { key: frame.key, image: frame.image, sha256: actual };
  });
  // Checking packet.json alone is insufficient: the browser reads the packet
  // embedded in index.html. Reconstruct the exact builder output from trusted inputs.
  const expectedHtml = template.toString('utf8')
    .replace('/*REVIEW_VALIDATOR*/', validator.toString('utf8'))
    .replace('/*REVIEW_PACKET*/ null', JSON.stringify(expected).replace(/</g, '\\u003c'));
  const html = read('index.html');
  assert.equal(sha(html), sha(expectedHtml), 'Review page differs from the trusted template and embedded packet');
  return {
    schemaVersion: 1, purpose: 'Local review bundle byte and binding verification',
    packetId: expected.packetId, htmlSha256: sha(html),
    imagesVerified: images.length, observations: expected.frames.reduce((n, f) => n + f.observations.length, 0),
    clips: new Set(expected.frames.map(f => f.clipId)).size, images,
    newInference: false, labelsVerified: false, adjudicated: false, promoted: false,
    limitations: [
      'Integrity is relative to the trusted repository manifest, not independent authentication of the source footage.',
      'This does not verify person labels, annotation independence, image decoding or detector accuracy.',
      'Files can change after verification. Keep the verified bundle intact and verify again after copying.',
    ],
  };
}

if (require.main === module) {
  try {
    const [directory, output, ...extra] = process.argv.slice(2);
    assert.ok(directory && output && !extra.length,
      'Usage: node verify-motion-review-bundle.cjs <local-bundle-directory> <new-report.json>');
    const expected = JSON.parse(fs.readFileSync(path.join(root, 'docs/benchmarks/motion-review-packet-v1.json')));
    const result = verifyBundle(directory, expected);
    result.verifierSha256 = sha(fs.readFileSync(__filename));
    fs.writeFileSync(output, JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
    console.log(JSON.stringify({ output, packetId: result.packetId, imagesVerified: result.imagesVerified, labelsVerified: false }));
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { verifyBundle };
