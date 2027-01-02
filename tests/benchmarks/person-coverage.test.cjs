const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { summarizeCoverage } = require('../../scripts/experiments/summarize-person-coverage.cjs');
const { blankReview } = require('../../scripts/experiments/motion-review-labels.cjs');
const sha = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
function fixture(actors = ['person-1', 'person-1', 'person-1'], visiblePeople = 2) {
  const content = { schemaVersion: 1, frames: [{ key: 'clip@1', clipId: 'clip',
    observations: actors.map((_, i) => ({ slot: i ? `multi-${i - 1}` : 'primary' })) }] };
  const packet = { ...content, packetId: sha(content) };
  const review = blankReview(packet);
  review.frames[0].visiblePeople = visiblePeople;
  review.frames[0].assignments.forEach((a, i) => { a.actor = actors[i]; });
  return { packet, review };
}
const frame = ({ packet, review }) => summarizeCoverage(packet, review).frames[0];

test('duplicate observations cannot hide an unrepresented actor; sources remain separate', () => {
  const row = frame(fixture());
  assert.equal(row.streams.primary.extraAssignmentsToSamePerson, 0);
  assert.equal(row.streams.multi.extraAssignmentsToSamePerson, 1);
  assert.equal(row.streams.combined.extraAssignmentsToSamePerson, 2);
  for (const stream of Object.values(row.streams)) {
    assert.equal(stream.assignedPeople, 1);
    assert.deepEqual(stream.unrepresentedPeople, { minimum: 1, maximum: 1 });
  }
});

test('uncertain and unreviewed slots widen conditional bounds instead of becoming misses or people', () => {
  const row = frame(fixture(['person-1', 'uncertain', 'unreviewed'], 4));
  assert.deepEqual(row.streams.combined.unrepresentedPeople, { minimum: 1, maximum: 3 });
  assert.deepEqual(row.streams.multi.unrepresentedPeople, { minimum: 2, maximum: 4 });
  assert.equal(row.streams.combined.unresolvedObservations, 2);
  assert.equal(row.streams.combined.nonPersonObservations, 0);
});

test('unknown count stays null and zero-person/empty frames stay explicit', () => {
  const unknown = fixture(['person-1', 'uncertain'], null);
  const report = summarizeCoverage(unknown.packet, unknown.review);
  assert.equal(report.totals.unreviewedCountFrames, 1);
  for (const stream of Object.values(report.frames[0].streams)) assert.equal(stream.unrepresentedPeople, null);
  for (const stream of Object.values(frame(fixture([], 2)).streams)) {
    assert.equal(stream.observations, 0);
    assert.deepEqual(stream.unrepresentedPeople, { minimum: 2, maximum: 2 });
  }
  const zero = frame(fixture(['non-person', 'uncertain'], 0)).streams.combined;
  assert.equal(zero.nonPersonObservations, 1);
  assert.equal(zero.unresolvedObservations, 1);
  assert.deepEqual(zero.unrepresentedPeople, { minimum: 0, maximum: 0 });
});

test('distinct multi observations can cover actors missed by primary, without cross-frame identity totals', () => {
  const { packet, review } = fixture(['person-1', 'person-1', 'person-2']);
  const result = summarizeCoverage(packet, review);
  assert.deepEqual(result.frames[0].streams.primary.unrepresentedPeople, { minimum: 1, maximum: 1 });
  assert.deepEqual(result.frames[0].streams.multi.unrepresentedPeople, { minimum: 0, maximum: 0 });
  assert.equal('people' in result.totals, false);
});

test('packet tampering, missing assignments and unknown streams fail closed', () => {
  for (const mutate of [v => { v.packet.frames[0].key = 'tampered'; },
    v => v.review.frames[0].assignments.pop(),
    v => { v.review.frames[0].visiblePeople = 0; },
    v => {
      v.packet.frames[0].observations[1].slot = v.review.frames[0].assignments[1].slot = 'other';
      const { packetId, ...content } = v.packet;
      v.packet.packetId = v.review.packetId = sha(content);
    }]) {
    const value = fixture(); mutate(value);
    assert.throws(() => summarizeCoverage(value.packet, value.review));
  }
});

test('published provisional draft retains all four uncertainties and no adjudication claim', () => {
  const packet = require('../../docs/benchmarks/motion-review-packet-v1.json');
  const review = require('../../docs/benchmarks/motion-review-ai-draft-v1.json');
  const before = JSON.stringify(review);
  const report = summarizeCoverage(packet, review);
  assert.deepEqual(report.totals, { clips: 5, frames: 21, observations: 52, unreviewedCountFrames: 0 });
  assert.equal(report.frames.reduce((n, f) => n + f.streams.combined.unresolvedObservations, 0), 4);
  assert.equal(report.input.declaredHumanAdjudicated, false);
  assert.equal(report.adjudicated, false);
  assert.equal(report.promoted, false);
  assert.equal(report.newInference, false);
  assert.equal(JSON.stringify(review), before);
  assert.match(report.warning, /not recall/);
});

test('CLI records code provenance, refuses overwrites and leaves no report for invalid input', () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'artae-person-coverage-'));
  try {
    const value = fixture();
    const paths = ['packet', 'review'].map(key => {
      const file = path.join(folder, `${key}.json`);
      fs.writeFileSync(file, JSON.stringify(value[key])); return file;
    });
    const output = path.join(folder, 'coverage.json');
    const run = destination => spawnSync(process.execPath,
      [path.resolve(__dirname, '../../scripts/experiments/summarize-person-coverage.cjs'), ...paths, destination], { encoding: 'utf8' });
    assert.equal(run(output).status, 0);
    const original = fs.readFileSync(output, 'utf8');
    assert.equal(Object.keys(JSON.parse(original).sourceSha256).length, 3);
    for (const hash of Object.values(JSON.parse(original).sourceSha256)) assert.match(hash, /^[a-f0-9]{64}$/);
    assert.equal(run(output).status, 1);
    assert.equal(fs.readFileSync(output, 'utf8'), original);
    assert.equal(run(paths[1]).status, 1);
    assert.deepEqual(JSON.parse(fs.readFileSync(paths[1])), value.review);
    fs.writeFileSync(paths[1], '{}');
    assert.equal(run(path.join(folder, 'invalid.json')).status, 1);
    assert.equal(fs.existsSync(path.join(folder, 'invalid.json')), false);
  } finally {
    assert.equal(path.dirname(path.resolve(folder)), path.resolve(os.tmpdir()));
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

test('multi adds distinct people once and separates shared assignments from repeats', () => {
  const row = frame(fixture(['person-1', 'person-1', 'person-2', 'person-2'], 2));
  assert.deepEqual(row.assignedOverlap, { primaryOnly: 0, shared: 1, multiOnly: 1 });
  assert.deepEqual(row.additionalPeopleFromMulti, { minimum: 1, maximum: 1 });
  assert.deepEqual(frame(fixture(['person-1', 'non-person'], 1)).assignedOverlap,
    { primaryOnly: 1, shared: 0, multiOnly: 0 });
});

test('unresolved primary can absorb one multi actor and visible count caps new actors', () => {
  const labels = ['uncertain', 'person-1', 'person-2', 'uncertain', 'unreviewed'];
  for (const [count, maximum] of [[2, 2], [3, 3], [null, 4]]) {
    assert.deepEqual(frame(fixture(labels, count)).additionalPeopleFromMulti, { minimum: 1, maximum });
  }
  assert.deepEqual(frame(fixture([], null)).additionalPeopleFromMulti, { minimum: 0, maximum: 0 });
  assert.deepEqual(frame(fixture(['person-1', 'uncertain'], 1)).additionalPeopleFromMulti,
    { minimum: 0, maximum: 0 });
});

function sequence(samples, field = "streamChanges") {
  const content = { schemaVersion: 1, frames: samples.map(([clipId, decodedSeconds, actors]) => ({
    clipId, decodedSeconds, key: clipId + '@' + decodedSeconds,
    observations: fixture(actors).packet.frames[0].observations,
  })) };
  const packet = { ...content, packetId: sha(content) };
  const review = blankReview(packet);
  review.frames.forEach((row, i) => {
    row.assignments.forEach((a, j) => { a.actor = samples[i][2][j]; });
  });
  return summarizeCoverage(packet, review)[field];
}

test('compare actors in decoded order within each clip and ignore multi slot permutations', () => {
  const changes = sequence([
    ['a', 3.9, ['person-2', 'person-4']],
    ['b', 3.85, ['person-2', 'person-2']],
    ['a', 3.8, ['person-2', 'person-4', 'person-2']],
    ['a', 3.5, ['person-2', 'person-2', 'person-4']],
  ]);
  assert.deepEqual(changes, [{ clipId: 'a', actor: 'person-2', from: 'a@3.8', to: 'a@3.9',
    before: { primary: true, multi: 1 }, after: { primary: true, multi: 0 } }]);
});

test('unknown samples interrupt continuity and duplicate assignments remain visible', () => {
  assert.deepEqual(sequence([['a', 0, ['person-1']], ['a', 1, ['unreviewed']],
    ['a', 2, ['uncertain', 'person-1']]]), []);
  const changes = sequence([['a', 0, ['person-1', 'person-1']], ['a', 1, ['person-1', 'person-1', 'person-1']]]);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].after.multi, 2);
  assert.throws(() => sequence([['a', -1, []], ['a', 1, []]]), /Invalid decoded/);
});

test('an absent assignment retains unresolved slots on the missing side of each transition', () => {
  const gaps = sequence([
    ['a', 3, ['person-1']],
    ['b', 2, ['person-2']],
    ['a', 1, ['person-1', 'person-1']],
    ['a', 2, ['uncertain', 'unreviewed', 'non-person']],
  ], 'assignmentGaps');
  assert.deepEqual(gaps, [
    { clipId: 'a', actor: 'person-1', from: 'a@1', to: 'a@2', absentAt: 'a@2', unresolvedSlots: ['primary', 'multi-0'] },
    { clipId: 'a', actor: 'person-1', from: 'a@2', to: 'a@3', absentAt: 'a@2', unresolvedSlots: ['primary', 'multi-0'] },
  ]);
});

test('equal person counts can hide a change in assigned actors even without unknown slots', () => {
  const gaps = sequence([['a', 0, ['person-1']], ['a', 1, ['person-2']]], 'assignmentGaps');
  assert.deepEqual(gaps.map(g => [g.actor, g.absentAt, g.unresolvedSlots]),
    [['person-1', 'a@1', []], ['person-2', 'a@0', []]]);
  assert.deepEqual(sequence([['a', 0, []], ['a', 1, []]], 'assignmentGaps'), []);
});
