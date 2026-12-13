import { cp, mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sourceDirectory = path.join(appDirectory, 'src');
const outputDirectory = path.join(appDirectory, 'dist');
const officialEbsUrl = 'https://signal.tempestmainframe.com';

await rm(outputDirectory, { recursive: true, force: true });
await mkdir(outputDirectory, { recursive: true });
const playerSource = path.resolve(appDirectory, '../twitch-bits-extension/src');
for (const name of ['video_overlay.html', 'video_component.html', 'viewer.js', 'styles.css']) {
  await cp(path.join(playerSource, name), path.join(outputDirectory, name));
}
for (const name of ['config.html', 'config.js']) {
  await cp(path.join(sourceDirectory, name), path.join(outputDirectory, name));
}
const mockMode = process.env.TEMPEST_EXTENSION_MOCK_MODE === '1';
if (mockMode) await cp(path.join(playerSource, 'mock-catalog.json'), path.join(outputDirectory, 'mock-catalog.json'));
const configuredEbsUrl = String(mockMode ? '' : process.env.TEMPEST_EXTENSION_EBS_URL || officialEbsUrl).trim().replace(/\/$/, '');
if (configuredEbsUrl) {
  const url = new URL(configuredEbsUrl);
  const localDevelopment = url.protocol === 'http:' && ['127.0.0.1', 'localhost', '::1'].includes(url.hostname);
  if (url.protocol !== 'https:' && !localDevelopment) throw new Error('TEMPEST_EXTENSION_EBS_URL must use HTTPS, except for localhost development.');
  if (url.username || url.password || url.search || url.hash) throw new Error('TEMPEST_EXTENSION_EBS_URL must be a clean service origin without credentials, query, or fragment.');
}
await writeFile(path.join(outputDirectory, 'runtime-config.json'), `${JSON.stringify({
  schemaVersion: 1,
  ebsBaseUrl: configuredEbsUrl,
  mockMode,
  playerApi: 'overlay'
}, null, 2)}\n`, 'utf8');
console.log(`Built Twitch Extension assets in ${outputDirectory}`);
