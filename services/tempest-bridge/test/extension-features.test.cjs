const assert = require('node:assert/strict');
const { mkdtemp, readFile } = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { TempestExtensionFeaturePlacements } = require('../dist/extension-features');

const definitions = [
  { id: 'tempest.dice.roll', name: 'Roll a d20', group: 'Stream Games', description: 'Roll on stream.', defaultDestinations: [] },
  { id: 'tempest.effect.spark', name: 'Spark Effect', group: 'Stream Effects', description: 'Show a stream effect.', defaultDestinations: [] }
];

test('merges legacy video and panel placements into Mainframe and preserves disabled features', async () => {
  const dataDirectory = await mkdtemp(path.join(os.tmpdir(), 'tempest-extension-features-'));
  let placements = new TempestExtensionFeaturePlacements(dataDirectory);
  await placements.initialize();

  assert.deepEqual(placements.destinations('tempest.dice.roll', []), []);
  assert.deepEqual(placements.list(definitions).map((feature) => [feature.id, feature.destinations, feature.customized]), [
    ['tempest.dice.roll', [], false],
    ['tempest.effect.spark', [], false]
  ]);

  const panelOnly = await placements.update('tempest.dice.roll', { destinations: ['mainframe'] }, definitions);
  assert.deepEqual(panelOnly.destinations, ['mainframe']);
  assert.equal(panelOnly.customized, true);
  const overlayOnly = await placements.update('tempest.effect.spark', { destinations: ['streaming'] }, definitions);
  assert.deepEqual(overlayOnly.destinations, ['mainframe']);

  placements = new TempestExtensionFeaturePlacements(dataDirectory);
  await placements.initialize();
  assert.deepEqual(placements.destinations('tempest.dice.roll', []), ['mainframe']);
  assert.deepEqual(placements.destinations('tempest.effect.spark', []), ['mainframe']);

  const saved = JSON.parse(await readFile(path.join(dataDirectory, 'extension-feature-placements.json'), 'utf8'));
  assert.deepEqual(saved.placements, { 'tempest.dice.roll': ['mainframe'], 'tempest.effect.spark': ['mainframe'] });

  const restored = await placements.reset(definitions);
  assert.deepEqual(restored.map((feature) => feature.destinations), [[], []]);
  await assert.rejects(() => placements.update('tempest.unknown', { destinations: ['streaming'] }, definitions), /was not found/);
  await assert.rejects(() => placements.update('tempest.dice.roll', { destinations: ['mobile'] }, definitions), /mainframe or streaming/);
});
