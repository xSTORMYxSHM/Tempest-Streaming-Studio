const test = require('node:test');
const assert = require('node:assert/strict');
const { TempestDiscordRpcClient, DISCORD_RPC_AUTHORIZATION_SCOPES, describeDiscordRpcFailure, discordIpcPaths, encodeDiscordRpcFrame, readDiscordRpcFrames } = require('../dist/discord-rpc');
const { readFileSync } = require('node:fs');
const path = require('node:path');

test('requests Discord voice RPC permissions and explains approval failures', () => {
  assert.deepEqual(DISCORD_RPC_AUTHORIZATION_SCOPES, ['rpc', 'identify', 'rpc.voice.read']);
  assert.match(describeDiscordRpcFailure(new Error('OAuth2 Error: invalid_scope')).message, /App Tester/);
  assert.match(describeDiscordRpcFailure(new Error('Application is not approved for RPC')).message, /App Tester/);
});

test('tries both Windows Discord named-pipe forms across all ten IPC slots', () => {
  const paths = discordIpcPaths('win32');
  assert.equal(paths.length, 20);
  assert.deepEqual(paths.slice(0, 4), [
    '\\\\.\\pipe\\discord-ipc-0',
    '\\\\?\\pipe\\discord-ipc-0',
    '\\\\.\\pipe\\discord-ipc-1',
    '\\\\?\\pipe\\discord-ipc-1'
  ]);
  assert.equal(new Set(paths).size, paths.length);
  assert.equal(paths.at(-1), '\\\\?\\pipe\\discord-ipc-9');
});

test('encodes and incrementally reads Discord RPC IPC frames', () => {
  const first = encodeDiscordRpcFrame(0, { v: 1, client_id: '123' });
  const second = encodeDiscordRpcFrame(1, { cmd: 'GET_SELECTED_VOICE_CHANNEL', nonce: 'n-1', args: {} });
  assert.equal(first.readUInt32LE(0), 0);
  assert.equal(first.readUInt32LE(4), first.length - 8);
  const partial = readDiscordRpcFrames(Buffer.concat([first, second.subarray(0, 10)]));
  assert.equal(partial.frames.length, 1);
  assert.deepEqual(partial.frames[0].payload, { v: 1, client_id: '123' });
  const complete = readDiscordRpcFrames(Buffer.concat([partial.remaining, second.subarray(10)]));
  assert.equal(complete.frames.length, 1);
  assert.equal(complete.frames[0].opcode, 1);
  assert.equal(complete.frames[0].payload.cmd, 'GET_SELECTED_VOICE_CHANNEL');
  assert.equal(complete.remaining.length, 0);
});

test('rejects oversized Discord RPC frames before allocation', () => {
  const invalid = Buffer.alloc(8);
  invalid.writeUInt32LE(1, 0);
  invalid.writeUInt32LE(17 * 1024 * 1024, 4);
  assert.throws(() => readDiscordRpcFrames(invalid), /oversized frame/);
});

test('cleans up Discord READY polling and bounds queued dispatch state', () => {
  const source = readFileSync(path.join(__dirname, '..', 'dist', 'discord-rpc.js'), 'utf8');
  assert.match(source, /clearInterval\(poll\);\s*this\.eventWaiters\.delete\(evt\);\s*reject/);
  assert.match(source, /this\.eventWaiters\.set\(evt, \[data\]\)/);
  assert.match(source, /this\.eventWaiters\.clear\(\)/);
  assert.match(source, /refreshSelectedChannelCoalesced/);
  assert.match(source, /this\.channelRefreshPending = true/);
});

test('a rejected expired refresh can be followed by a fresh interactive authorization', async () => {
  const client = new TempestDiscordRpcClient({
    clientId: 'test', tokenExchangeUrl: 'https://example.test', tokenStore: {
      available: true, load: async () => ({ accessToken: 'old', refreshToken: 'revoked', expiresAt: new Date(0).toISOString() })
    }, publishState: async () => {}
  });
  const attempts = [];
  client.openPipe = async () => {};
  client.waitForEvent = async () => ({});
  client.refresh = async () => { attempts.push('refresh'); throw new Error('invalid_grant'); };
  client.authorize = async () => { attempts.push('authorize'); return { accessToken: 'fresh' }; };
  client.command = async (cmd, args) => { if (cmd === 'AUTHENTICATE') attempts.push(args.access_token); };
  client.refreshSelectedChannelCoalesced = async () => {};
  assert.equal((await client.connect(false)).state, 'authorization-required');
  assert.deepEqual(attempts, ['refresh']);
  assert.equal((await client.connect(true)).state, 'connected');
  assert.deepEqual(attempts, ['refresh', 'refresh', 'authorize', 'fresh']);
});

test('forget clears local authorization and identity when the guest overlay is unavailable', async () => {
  let cleared = false;
  let published = false;
  const client = new TempestDiscordRpcClient({
    clientId: 'test', tokenExchangeUrl: 'https://example.test',
    tokenStore: { available: true, clear: async () => { cleared = true; } },
    publishState: async () => { published = true; throw new Error('bridge offline'); }
  });
  client.phase = 'connected';
  client.currentUserName = 'previous account';
  client.lastError = 'old failure';
  const status = await client.forget();
  assert.ok(cleared && published);
  assert.equal(status.state, 'authorization-required');
  assert.equal(status.userName, undefined);
  assert.equal(status.lastError, undefined);
});
