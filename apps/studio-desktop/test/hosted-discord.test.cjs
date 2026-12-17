const test = require('node:test');
const assert = require('node:assert/strict');
const { forgetHostedDiscordCredentials, getHostedDiscordInstallUrl, OFFICIAL_DISCORD_APPLICATION_ID, OFFICIAL_HOSTED_DISCORD_URL, validateHostedDiscordBaseUrl, validateHostedDiscordCredentials } = require('../dist/hosted-discord');

test('ships Tempest Signal as the hosted Discord control-plane default', () => {
  assert.equal(OFFICIAL_HOSTED_DISCORD_URL, 'https://signal.tempestmainframe.com');
  assert.equal(validateHostedDiscordBaseUrl(undefined), OFFICIAL_HOSTED_DISCORD_URL);
});

test('builds the official bot install independently from Studio pairing', async () => {
  const install = new URL(await getHostedDiscordInstallUrl(undefined));
  assert.equal(install.hostname, 'discord.com');
  assert.equal(install.searchParams.get('client_id'), OFFICIAL_DISCORD_APPLICATION_ID);
  assert.match(install.searchParams.get('scope'), /applications\.commands/);
});

test('accepts bounded tenant credentials and rejects insecure public endpoints', () => {
  const value = validateHostedDiscordCredentials({
    schemaVersion: 1,
    baseUrl: OFFICIAL_HOSTED_DISCORD_URL,
    bindingId: 'e378d19e-076d-44e0-b73c-3a0f3d094ea0',
    guildId: '12345678901234567',
    studioAlias: 'Main Studio',
    relayToken: 'a'.repeat(43),
    pairedAt: '2026-10-24T12:00:00.000Z'
  });
  assert.equal(value.guildId, '12345678901234567');
  assert.equal(value.studioAlias, 'Main Studio');
  assert.throws(() => validateHostedDiscordBaseUrl('http://signal.example.com'), /HTTPS/);
  assert.throws(() => validateHostedDiscordCredentials({ ...value, relayToken: 'short' }), /invalid/);
});

test('forget removes local pairing after a failed unlink and tolerates an already revoked binding', async (t) => {
  const { createServer } = require('node:http');
  const { mkdtemp, writeFile, access, rm } = require('node:fs/promises');
  const { tmpdir } = require('node:os');
  const path = require('node:path');
  const directory = await mkdtemp(path.join(tmpdir(), 'tempest-discord-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'credentials.bin');
  let status = 503;
  const server = createServer((request, response) => {
    assert.equal(request.method, 'DELETE');
    assert.equal(request.url, '/v1/discord/studio/current');
    assert.equal(request.headers.authorization, 'Bearer test-token');
    response.writeHead(status).end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const load = async () => ({ baseUrl: `http://127.0.0.1:${server.address().port}`, relayToken: 'test-token' });
  await writeFile(file, 'saved');
  assert.match(await forgetHostedDiscordCredentials(file, load), /tempest unlink/);
  await assert.rejects(access(file), { code: 'ENOENT' });
  status = 401;
  await writeFile(file, 'saved');
  assert.equal(await forgetHostedDiscordCredentials(file, load), '');
  await assert.rejects(access(file), { code: 'ENOENT' });
  await writeFile(file, 'unreadable');
  assert.match(await forgetHostedDiscordCredentials(file, async () => { throw new Error('decryption failed'); }), /tempest unlink/);
  await assert.rejects(access(file), { code: 'ENOENT' });
  assert.equal(await forgetHostedDiscordCredentials(file, async () => null), '');
});
