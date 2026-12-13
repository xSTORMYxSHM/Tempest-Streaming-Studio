import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('packages the Mainframe overlay and component with the same hosted action client', async () => {
  for (const surface of ['overlay', 'component']) {
    const html = await readFile(path.join(appDirectory, 'dist', `video_${surface}.html`), 'utf8');
    assert.ok(html.includes(`data-surface="${surface}"`));
    assert.match(html, /Tempest Mainframe/);
    assert.match(html, /src="viewer.js"/);
    assert.match(html, /href="styles.css"/);
    assert.match(html, /twitch-ext\.min\.js/);
  }
  const config = await readFile(path.join(appDirectory, 'dist', 'config.html'), 'utf8');
  assert.match(config, /Video Overlay/);
  assert.match(config, /Video Component/);
  assert.match(config, /Unified Stage/);
  await assert.rejects(readFile(path.join(appDirectory, 'dist', 'panel.html')), /ENOENT/);
});

test('generates a public runtime configuration without secrets', async () => {
  const runtime = JSON.parse(await readFile(path.join(appDirectory, 'dist', 'runtime-config.json'), 'utf8'));
  assert.equal(runtime.schemaVersion, 1);
  assert.equal(runtime.ebsBaseUrl, 'https://signal.tempestmainframe.com');
  assert.equal(runtime.mockMode, false);
  assert.equal(runtime.playerApi, 'overlay');
  assert.equal(Object.keys(runtime).some((key) => /secret|token/i.test(key)), false);
});

test('allows Twitch Extension Supervisor to embed local-test assets', async () => {
  const server = await readFile(path.join(appDirectory, 'server.mjs'), 'utf8');
  assert.match(server, /https:\/\/supervisor\.ext-twitch\.tv/);
  assert.match(server, /https:\/\/extension-files\.twitch\.tv/);
});
