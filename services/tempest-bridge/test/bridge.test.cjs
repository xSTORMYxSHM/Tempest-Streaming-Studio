const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, readFile, writeFile } = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const WebSocket = require('ws');
const { startTempestBridge, TempestTwitchVisualAlertCatalog } = require('../dist');
const { createBridgeMessage, TEMPEST_STUDIO_VERSION } = require('@tempest/contracts');

const application = {
  schemaVersion: 1,
  id: 'com.tempestmainframe.test-client',
  name: 'Test Client',
  version: '1.0.0',
  apiVersion: '1.0',
  state: 'development',
  capabilities: { provides: ['test.events'], consumes: ['system.health'] },
  assetTypes: { reads: ['tempest.scene'], writes: ['tempest.profile'] }
};

test('selects the highest-priority matching Twitch alert variant and keeps the base fallback', async () => {
  const dataDirectory = await mkdtemp(path.join(os.tmpdir(), 'tempest-twitch-variant-test-'));
  const catalog = new TempestTwitchVisualAlertCatalog(dataDirectory);
  await catalog.initialize();
  const base = catalog.find('twitch.cheer');
  assert.ok(base);
  await catalog.update('twitch.cheer', {
    alertVariants: [
      { schemaVersion: 1, id: 'large', name: 'Large Cheer', enabled: true, priority: 5, condition: { minimumBits: 500 }, durationMs: 5000, volume: 0.6, accent: '#22CCFF', design: base.design },
      { schemaVersion: 1, id: 'mega', name: 'Mega Cheer', enabled: true, priority: 20, condition: { minimumBits: 1000 }, durationMs: 8000, volume: 0.9, accent: '#FF44AA', design: { ...base.design, preset: 'cinematic' } }
    ]
  });
  const event = (id, bits) => ({ schemaVersion: 1, id, topic: 'viewer.cheer.received', occurredAt: new Date().toISOString(), source: 'twitch', channel: { id: 'channel' }, viewer: { id: 'viewer', displayName: 'Variant Tester' }, payload: { bits } });
  const mega = catalog.findForEvent(event('mega-event', 1500));
  assert.equal(mega.selectedVariantId, 'mega');
  assert.equal(mega.name, 'Mega Cheer');
  assert.equal(mega.durationMs, 8000);
  assert.equal(mega.design.preset, 'cinematic');
  const large = catalog.findForEvent(event('large-event', 750));
  assert.equal(large.selectedVariantId, 'large');
  const fallback = catalog.findForEvent(event('base-event', 100));
  assert.equal(fallback.selectedVariantId, undefined);
  assert.equal(fallback.name, 'Cheer / Bits');
});

test('configures which Mainframe layouts show each viewer feature', async (context) => {
  const dataDirectory = await mkdtemp(path.join(os.tmpdir(), 'tempest-extension-placement-api-'));
  const runtime = await startTempestBridge({ port: 0, dataDirectory, logger: { info() {}, warn() {}, error() {} } });
  context.after(() => runtime.close());
  const headers = { 'Content-Type': 'application/json', 'X-Tempest-Token': runtime.token };

  const initial = await fetch(`${runtime.baseUrl}/v1/extension-features`, { headers }).then((response) => response.json());
  const dice = initial.features.find((feature) => feature.id === 'tempest.dice.roll');
  assert.deepEqual(dice.destinations, []);
  assert.equal(dice.customized, false);

  const moved = await fetch(`${runtime.baseUrl}/v1/extension-features/${encodeURIComponent(dice.id)}`, {
    method: 'POST', headers, body: JSON.stringify({ destinations: ['mainframe'] })
  });
  assert.equal(moved.status, 200);
  assert.deepEqual((await moved.json()).feature.destinations, ['mainframe']);

  const hidden = await fetch(`${runtime.baseUrl}/v1/extension-features/${encodeURIComponent('tempest.dice.roll')}`, {
    method: 'POST', headers, body: JSON.stringify({ destinations: [] })
  });
  assert.equal(hidden.status, 200);
  assert.deepEqual((await hidden.json()).feature.destinations, []);

  const restored = await fetch(`${runtime.baseUrl}/v1/extension-features/reset`, { method: 'POST', headers, body: '{}' }).then((response) => response.json());
  assert.deepEqual(restored.features.find((feature) => feature.id === 'tempest.dice.roll').destinations, []);
});

test('persists applications and assets behind authenticated routes', async (context) => {
  const dataDirectory = await mkdtemp(path.join(os.tmpdir(), 'tempest-bridge-test-'));
  const runtime = await startTempestBridge({
    port: 0,
    dataDirectory,
    logger: { info() {}, warn() {}, error() {} },
    chatbotFetchImplementation: async (url) => {
      assert.equal(String(url), 'https://radio.example/api/nowplaying/station');
      return new Response(JSON.stringify({
        is_online: true,
        station: { name: 'Example Radio' },
        now_playing: { song: { artist: 'Aster Null', title: 'Error Stars', album: 'The Coordinates Are Laughing' } }
      }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
  });
  context.after(() => runtime.close());

  const health = await fetch(`${runtime.baseUrl}/health`).then((response) => response.json());
  assert.equal(health.status, 'online');
  assert.equal(health.productVersion, TEMPEST_STUDIO_VERSION);

  const unauthorized = await fetch(`${runtime.baseUrl}/v1/applications`);
  assert.equal(unauthorized.status, 401);

  const headers = { 'Content-Type': 'application/json', 'X-Tempest-Token': runtime.token };
  await fetch(`${runtime.baseUrl}/v1/chatbot/configuration`, { method: 'POST', headers, body: JSON.stringify({ nowPlayingProvider: { provider: 'azuracast', stationName: 'Example Radio', apiUrl: 'https://radio.example/api/nowplaying/station', publicPlayerUrl: 'https://radio.example/public/station' } }) });
  const registered = await fetch(`${runtime.baseUrl}/v1/applications`, {
    method: 'POST', headers, body: JSON.stringify(application)
  });
  assert.equal(registered.status, 201);

  const assetResponse = await fetch(`${runtime.baseUrl}/v1/assets`, {
    method: 'POST', headers, body: JSON.stringify({
      schemaVersion: 1,
      id: 'com.tempestmainframe.asset.test-scene',
      type: 'tempest.scene',
      name: 'Test Scene',
      version: '1.0.0',
      producer: application.id,
      uri: 'file:///test.scene'
    })
  });
  assert.equal(assetResponse.status, 201);

  const applications = await fetch(`${runtime.baseUrl}/v1/applications`, { headers }).then((response) => response.json());
  const assets = await fetch(`${runtime.baseUrl}/v1/assets`, { headers }).then((response) => response.json());
  const radio = await fetch(`${runtime.baseUrl}/v1/integrations/now-playing`, { headers }).then((response) => response.json());
  assert.equal(applications.applications.length, 1);
  assert.equal(assets.assets.length, 1);
  assert.equal(radio.state, 'online');
  assert.equal(radio.nowPlaying.title, 'Error Stars');
});

test('enforces assigned-creator access before Extension interactions enter Studio', async (context) => {
  const dataDirectory = await mkdtemp(path.join(os.tmpdir(), 'tempest-interaction-access-test-'));
  const runtime = await startTempestBridge({ port: 0, dataDirectory, logger: { info() {}, warn() {}, error() {} } });
  context.after(() => runtime.close());
  const headers = { 'Content-Type': 'application/json', 'X-Tempest-Token': runtime.token };
  const configured = await fetch(`${runtime.baseUrl}/v1/chatbot/configuration`, {
    method: 'POST', headers, body: JSON.stringify({
      firstChatShoutouts: { enabled: false, channels: ['creator_one'] },
      interactionAccess: { mode: 'assigned-creators', allowBroadcasterAndModerators: true }
    })
  });
  assert.equal(configured.status, 200);
  const event = (id, viewer) => ({ schemaVersion: 1, id, topic: 'viewer.interaction.requested', occurredAt: new Date().toISOString(), source: 'twitch', channel: { id: '546679431' }, viewer, payload: { action: 'sound-alert.hype-pulse' } });
  const unlinked = await fetch(`${runtime.baseUrl}/v1/integrations/twitch/events`, { method: 'POST', headers, body: JSON.stringify(event('restricted-unlinked', { id: 'Uviewer123', roles: ['viewer'] })) });
  assert.equal(unlinked.status, 403);
  assert.equal((await unlinked.json()).code, 'identity_required');
  const moderator = await fetch(`${runtime.baseUrl}/v1/integrations/twitch/events`, { method: 'POST', headers, body: JSON.stringify(event('restricted-moderator', { id: '303', roles: ['moderator'] })) });
  assert.equal(moderator.status, 202);
});

test('starts Twitch extension dice on the physical Browser Source and enforces shared cooldowns', async (context) => {
  const dataDirectory = await mkdtemp(path.join(os.tmpdir(), 'tempest-extension-dice-test-'));
  const runtime = await startTempestBridge({ port: 0, dataDirectory, logger: { info() {}, warn() {}, error() {} } });
  context.after(() => runtime.close());
  const headers = { 'Content-Type': 'application/json', 'X-Tempest-Token': runtime.token };
  const enabled = await fetch(`${runtime.baseUrl}/v1/dice-overlay/settings`, { method: 'POST', headers, body: JSON.stringify({ enabled: true }) });
  assert.equal(enabled.status, 200);
  const registered = await fetch(`${runtime.baseUrl}/dice-overlay/poll`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).then((response) => response.json());
  await fetch(`${runtime.baseUrl}/dice-overlay/client-status`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clientId: registered.clientId, state: 'ready', theme: 'default', renderer: 'onscreen' })
  });
  const event = (id, action, viewerId = 'Uviewer-dice') => ({
    schemaVersion: 1, id, topic: 'viewer.interaction.requested', occurredAt: new Date().toISOString(), source: 'twitch',
    channel: { id: '546679431' }, viewer: { id: viewerId, roles: ['viewer'] }, payload: { action }
  });

  const rollingResponse = fetch(`${runtime.baseUrl}/v1/integrations/twitch/events`, {
    method: 'POST', headers, body: JSON.stringify({ ...event('extension-dice-custom', 'tempest.dice.custom'), payload: { action: 'tempest.dice.custom', maximum: 37 } })
  });
  const commands = await fetch(`${runtime.baseUrl}/dice-overlay/poll`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clientId: registered.clientId, after: registered.revision })
  }).then((response) => response.json());
  const rollRequest = commands.events.find((entry) => entry.type === 'roll-request').payload;
  assert.equal(rollRequest.expression, '1d37');
  assert.equal(rollRequest.physicalSides, 100);
  assert.equal(rollRequest.rollerName, 'Twitch Viewer');

  const accepted = await rollingResponse;
  assert.equal(accepted.status, 202);
  assert.deepEqual(await accepted.json(), { accepted: true, expression: '1d37', cooldownMs: 30000, eventId: 'extension-dice-custom' });
  const coolingDown = await fetch(`${runtime.baseUrl}/v1/integrations/twitch/events`, {
    method: 'POST', headers, body: JSON.stringify(event('extension-dice-d20', 'tempest.dice.d20'))
  });
  assert.equal(coolingDown.status, 429);
  assert.equal((await coolingDown.json()).code, 'dice_cooldown');

  await fetch(`${runtime.baseUrl}/dice-overlay/result`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: rollRequest.id, token: rollRequest.token, values: [37] })
  });
  const diceStatus = await fetch(`${runtime.baseUrl}/v1/dice-overlay`, { headers }).then((response) => response.json());
  assert.equal(diceStatus.latestRoll.expression, '1d37');
  assert.equal(diceStatus.latestRoll.total, 37);
});

test('accepts authenticated WebSocket clients and sends a welcome envelope', async (context) => {
  const dataDirectory = await mkdtemp(path.join(os.tmpdir(), 'tempest-socket-test-'));
  const runtime = await startTempestBridge({ port: 0, dataDirectory, logger: { info() {}, warn() {}, error() {} } });
  context.after(() => runtime.close());

  const welcome = await new Promise((resolve, reject) => {
    const socket = new WebSocket(`${runtime.baseUrl.replace('http', 'ws')}/v1/socket?token=${runtime.token}`);
    socket.once('message', (data) => {
      resolve(JSON.parse(data.toString()));
      socket.close();
    });
    socket.once('error', reject);
  });
  assert.equal(welcome.kind, 'welcome');
  assert.equal(welcome.protocolVersion, '1.0');
});

test('routes a viewer dance, Broadcast sound and Stormframe AudioLink with the same run', async (context) => {
  const dataDirectory = await mkdtemp(path.join(os.tmpdir(), 'tempest-stormframe-audiolink-test-'));
  const audioPath = path.join(dataDirectory, 'reactive-alert.mp3');
  await writeFile(audioPath, Buffer.from([0x49, 0x44, 0x33]));
  const audioUri = pathToFileURL(audioPath).href;
  const runtime = await startTempestBridge({ port: 0, dataDirectory, logger: { info() {}, warn() {}, error() {} } });
  context.after(() => runtime.close());
  const headers = { 'Content-Type': 'application/json', 'X-Tempest-Token': runtime.token };

  const connect = async (applicationId, capabilities) => {
    const socket = new WebSocket(`${runtime.baseUrl.replace('http', 'ws')}/v1/socket?token=${runtime.token}`);
    context.after(() => socket.close());
    await new Promise((resolve, reject) => {
      socket.once('open', resolve);
      socket.once('error', reject);
    });
    socket.send(JSON.stringify(createBridgeMessage({
      kind: 'hello', source: applicationId,
      payload: { applicationId, version: '1.0.0', capabilities }
    })));
    return socket;
  };
  const stormframe = await connect('com.tempestmainframe.stormframe', ['avatar.audio.play', 'avatar.dance.play', 'avatar.expression.apply']);
  const broadcast = await connect('com.tempestmainframe.tempest-broadcast', [
    'broadcast.reaction.trigger', 'broadcast.reaction.clear', 'broadcast.audio.play',
    'broadcast.interaction.show', 'broadcast.interaction.clear'
  ]);
  await new Promise((resolve) => setTimeout(resolve, 20));

  const configured = await fetch(`${runtime.baseUrl}/v1/sound-alerts/${encodeURIComponent('sound-alert.hype-pulse')}`, {
    method: 'POST', headers, body: JSON.stringify({
      audioUri, volume: 0.42, broadcastAudioSource: 'Alert Sound', stormframeAudioLinkEnabled: true,
      stormframeDance: 'Crab Rave', stormframeExpression: 'Smile', durationMs: 1200
    })
  });
  assert.equal(configured.status, 200);
  const arm = await fetch(`${runtime.baseUrl}/v1/safety/arm`, { method: 'POST', headers, body: '{}' });
  assert.equal(arm.status, 200);

  const nextCommand = (socket, topic) => new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`${topic} was not delivered.`)), 1000);
    socket.on('message', (data) => {
      const message = JSON.parse(data.toString());
      if (message.kind !== 'command' || message.topic !== topic) return;
      clearTimeout(timeout);
      resolve(message);
    });
  });
  const stormframeCommand = nextCommand(stormframe, 'avatar.audio.play');
  const viewerDance = nextCommand(stormframe, 'avatar.dance.play');
  const viewerExpression = nextCommand(stormframe, 'avatar.expression.apply');
  const broadcastCommand = nextCommand(broadcast, 'broadcast.audio.play');
  const triggered = await fetch(`${runtime.baseUrl}/v1/sound-alerts/${encodeURIComponent('sound-alert.hype-pulse')}/trigger`, {
    method: 'POST', headers, body: JSON.stringify({ source: 'studio.operator', eventId: 'stormframe-audiolink-1', bypassCooldown: true })
  });
  assert.equal(triggered.status, 202);
  const [stormframeMessage, broadcastMessage] = await Promise.all([stormframeCommand, broadcastCommand]);
  const dance = await viewerDance;
  assert.equal(dance.correlationId, stormframeMessage.correlationId);
  assert.equal(dance.payload.arguments.stormframeDance, 'Crab Rave');
  assert.equal(dance.payload.lease.durationMs, 1200);
  const expression = await viewerExpression;
  assert.equal(expression.correlationId, dance.correlationId);
  assert.equal(expression.payload.arguments.stormframeExpression, 'Smile');
  assert.equal(stormframeMessage.correlationId, broadcastMessage.correlationId);
  assert.equal(stormframeMessage.payload.arguments.stormframeAudioUri, audioUri);
  assert.equal(stormframeMessage.payload.arguments.stormframeAudioVolume, 0.42);
  assert.equal(stormframeMessage.payload.arguments.name, 'Hype Pulse');
  assert.equal(broadcastMessage.payload.arguments.broadcastAudioSource, 'Alert Sound');
});

test('reports adapter identity, capabilities, and published health on the connections route', async (context) => {
  const dataDirectory = await mkdtemp(path.join(os.tmpdir(), 'tempest-adapter-health-test-'));
  const runtime = await startTempestBridge({ port: 0, dataDirectory, logger: { info() {}, warn() {}, error() {} } });
  context.after(() => runtime.close());
  const socket = new WebSocket(`${runtime.baseUrl.replace('http', 'ws')}/v1/socket?token=${runtime.token}`);
  context.after(() => socket.close());
  await new Promise((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });
  socket.send(JSON.stringify(createBridgeMessage({
    kind: 'hello',
    source: 'com.tempestmainframe.tempest-broadcast',
    payload: {
      applicationId: 'com.tempestmainframe.tempest-broadcast',
      version: '0.15.0',
      capabilities: ['broadcast.reaction.trigger', 'broadcast.status']
    }
  })));
  socket.send(JSON.stringify(createBridgeMessage({
    kind: 'publish',
    source: 'com.tempestmainframe.tempest-broadcast',
    topic: 'broadcast.status',
    payload: { ready: true, streaming: false, recording: true, activeLeases: 1, canvasProfile: { baseWidth: 3440, baseHeight: 1440, outputWidth: 2580, outputHeight: 1080, fpsNumerator: 60, fpsDenominator: 1 } }
  })));
  await new Promise((resolve) => setTimeout(resolve, 30));
  const headers = { 'X-Tempest-Token': runtime.token };
  const body = await fetch(`${runtime.baseUrl}/v1/connections`, { headers }).then((response) => response.json());
  assert.equal(body.connections[0].applicationId, 'com.tempestmainframe.tempest-broadcast');
  assert.equal(body.connections[0].version, '0.15.0');
  assert.deepEqual(body.connections[0].capabilities, ['broadcast.reaction.trigger', 'broadcast.status']);
  assert.equal(body.connections[0].status.recording, true);
  assert.equal(body.connections[0].status.activeLeases, 1);
  assert.deepEqual(body.connections[0].status.canvasProfile, { baseWidth: 3440, baseHeight: 1440, outputWidth: 2580, outputHeight: 1080, fpsNumerator: 60, fpsDenominator: 1 });
  const runtimeSummary = await fetch(`${runtime.baseUrl}/v1/runtime-summary`, { headers }).then((response) => response.json());
  assert.equal(runtimeSummary.health.status, 'online');
  assert.equal(runtimeSummary.connections[0].applicationId, 'com.tempestmainframe.tempest-broadcast');
  assert.equal(runtimeSummary.dualFormat.state, 'update-required');
  assert.equal(runtimeSummary.simulcast.state, 'update-required');
  assert.deepEqual(runtimeSummary.runs, []);
  assert.equal(runtimeSummary.safety.armed, true);
  const dualFormat = await fetch(`${runtime.baseUrl}/v1/broadcast/dual-format`, { headers }).then((response) => response.json());
  assert.equal(dualFormat.state, 'update-required');
  assert.equal(dualFormat.ready, false);
});

test('retains Stormframe avatar readiness published through its advertised status capability', async (context) => {
  const dataDirectory = await mkdtemp(path.join(os.tmpdir(), 'tempest-stormframe-status-test-'));
  const runtime = await startTempestBridge({ port: 0, dataDirectory, logger: { info() {}, warn() {}, error() {} } });
  context.after(() => runtime.close());
  const socket = new WebSocket(`${runtime.baseUrl.replace('http', 'ws')}/v1/socket?token=${runtime.token}`);
  context.after(() => socket.close());
  await new Promise((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });
  socket.send(JSON.stringify(createBridgeMessage({
    kind: 'hello', source: 'com.tempestmainframe.stormframe',
    payload: {
      applicationId: 'com.tempestmainframe.stormframe', version: '0.32.0',
      capabilities: ['avatar.audio.play', 'avatar.status']
    }
  })));
  socket.send(JSON.stringify(createBridgeMessage({
    kind: 'publish', source: 'com.tempestmainframe.stormframe', topic: 'avatar.status',
    payload: { ready: true, status: 'online', character: 'Test Avatar', mediaTransport: 'spout', mediaActive: true }
  })));
  await new Promise((resolve) => setTimeout(resolve, 30));

  const body = await fetch(`${runtime.baseUrl}/v1/connections`, { headers: { 'X-Tempest-Token': runtime.token } }).then((response) => response.json());
  const connection = body.connections.find((entry) => entry.applicationId === 'com.tempestmainframe.stormframe');
  assert.ok(connection);
  assert.equal(connection.version, '0.32.0');
  assert.equal(connection.statusTopic, 'avatar.status');
  assert.equal(connection.status.ready, true);
  assert.equal(connection.status.character, 'Test Avatar');
  assert.equal(connection.status.mediaActive, true);
  assert.match(connection.statusReportedAt, /^\d{4}-\d{2}-\d{2}T/);
});

test('guards and dispatches production Twitch Dual Format controls', async (context) => {
  const dataDirectory = await mkdtemp(path.join(os.tmpdir(), 'tempest-dual-format-test-'));
  const runtime = await startTempestBridge({ port: 0, dataDirectory, logger: { info() {}, warn() {}, error() {} } });
  context.after(() => runtime.close());
  const headers = { 'Content-Type': 'application/json', 'X-Tempest-Token': runtime.token };
  const offline = await fetch(`${runtime.baseUrl}/v1/broadcast/dual-format`, { headers }).then((response) => response.json());
  assert.equal(offline.state, 'broadcast-offline');

  const socket = new WebSocket(`${runtime.baseUrl.replace('http', 'ws')}/v1/socket?token=${runtime.token}`);
  context.after(() => socket.close());
  await new Promise((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });
  socket.send(JSON.stringify(createBridgeMessage({
    kind: 'hello', source: 'com.tempestmainframe.tempest-broadcast',
    payload: {
      applicationId: 'com.tempestmainframe.tempest-broadcast', version: '0.22.0',
      capabilities: ['broadcast.status', 'broadcast.dual-format.configure', 'broadcast.dual-format.preview']
    }
  })));
  const publishStatus = (streaming) => socket.send(JSON.stringify(createBridgeMessage({
    kind: 'publish', source: 'com.tempestmainframe.tempest-broadcast', topic: 'broadcast.status',
    payload: {
      ready: true, streaming, recording: false,
      dualFormat: {
        supported: true, enabled: true, enhancedBroadcastingEnabled: true, additionalCanvasSelected: true,
        canvas: { id: 'vertical-canvas', name: 'Mobile Main', baseWidth: 1080, baseHeight: 1920, outputWidth: 1080, outputHeight: 1920, fpsNumerator: 60, fpsDenominator: 1 },
        sceneLinksReady: true, linkedScenes: 4, totalScenes: 4, audioReady: true, browserSourcesReady: true, previewAvailable: true
      }
    }
  })));
  publishStatus(false);
  await new Promise((resolve) => setTimeout(resolve, 30));

  const ready = await fetch(`${runtime.baseUrl}/v1/broadcast/dual-format`, { headers }).then((response) => response.json());
  assert.equal(ready.state, 'ready');
  assert.equal(ready.ready, true);
  assert.equal(ready.canvas.outputWidth, 1080);
  assert.ok(ready.checks.every((check) => check.ready));

  const configureCommand = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Dual Format configuration command was not delivered.')), 1000);
    socket.on('message', (data) => {
      const message = JSON.parse(data.toString());
      if (message.kind !== 'command' || message.topic !== 'broadcast.dual-format.configure') return;
      clearTimeout(timeout);
      resolve(message);
    });
  });
  const configured = await fetch(`${runtime.baseUrl}/v1/broadcast/dual-format/configure`, {
    method: 'POST', headers, body: JSON.stringify({ enabled: true, canvasPreset: '720x1280', canvasName: 'Vertical Test' })
  });
  assert.equal(configured.status, 202);
  const command = await configureCommand;
  assert.equal(command.payload.arguments.enabled, true);
  assert.equal(command.payload.arguments.enhancedBroadcasting, true);
  assert.equal(command.payload.arguments.additionalCanvas.outputWidth, 720);
  assert.equal(command.payload.arguments.additionalCanvas.outputHeight, 1280);
  assert.equal(command.payload.arguments.additionalCanvas.fps, 'follow-main');
  assert.equal(command.payload.arguments.verticalBrowserSources.twitchAlerts.url, `${runtime.baseUrl}/visual-alerts/twitch?orientation=vertical`);
  assert.equal(command.payload.arguments.verticalBrowserSources.twitchAlerts.audio, false);
  assert.equal(command.payload.arguments.verticalBrowserSources.chatOverlay, null);

  const previewCommand = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Dual Format preview command was not delivered.')), 1000);
    socket.on('message', (data) => {
      const message = JSON.parse(data.toString());
      if (message.kind !== 'command' || message.topic !== 'broadcast.dual-format.preview') return;
      clearTimeout(timeout);
      resolve(message);
    });
  });
  assert.equal((await fetch(`${runtime.baseUrl}/v1/broadcast/dual-format/preview`, { method: 'POST', headers, body: '{}' })).status, 202);
  assert.equal((await previewCommand).payload.arguments.orientation, 'vertical');

  publishStatus(true);
  await new Promise((resolve) => setTimeout(resolve, 30));
  const blocked = await fetch(`${runtime.baseUrl}/v1/broadcast/dual-format/configure`, {
    method: 'POST', headers, body: JSON.stringify({ enabled: false })
  });
  assert.equal(blocked.status, 409);
  assert.match((await blocked.json()).error, /Stop streaming/);
});

test('guards and dispatches Twitch production output controls', async (context) => {
  const dataDirectory = await mkdtemp(path.join(os.tmpdir(), 'tempest-simulcast-test-'));
  const runtime = await startTempestBridge({ port: 0, dataDirectory, logger: { info() {}, warn() {}, error() {} } });
  context.after(() => runtime.close());
  const headers = { 'Content-Type': 'application/json', 'X-Tempest-Token': runtime.token };
  const socket = new WebSocket(`${runtime.baseUrl.replace('http', 'ws')}/v1/socket?token=${runtime.token}`);
  context.after(() => socket.close());
  await new Promise((resolve, reject) => {
    socket.once('open', resolve);
    socket.once('error', reject);
  });
  socket.send(JSON.stringify(createBridgeMessage({
    kind: 'hello', source: 'com.tempestmainframe.tempest-broadcast',
    payload: {
      applicationId: 'com.tempestmainframe.tempest-broadcast', version: '0.22.0',
      capabilities: ['broadcast.status', 'broadcast.simulcast.configure', 'broadcast.simulcast.preflight', 'broadcast.simulcast.start', 'broadcast.simulcast.stop']
    }
  })));
  const publishStatus = (overrides = {}) => socket.send(JSON.stringify(createBridgeMessage({
    kind: 'publish', source: 'com.tempestmainframe.tempest-broadcast', topic: 'broadcast.status',
    payload: {
      ready: true, streaming: false, recording: false,
      simulcast: {
        supported: true, enabled: true, configured: true, twitchServiceReady: true,
        dualFormatReady: true, uploadCapacityKbps: 30000,
        uploadCapacityConfigured: true, estimatedRequiredKbps: 18000, uploadHeadroomReady: true, recordingWithStream: false,
        lastPreflightPassed: true, lastPreflightAt: new Date().toISOString(),
        twitch: { state: 'offline', active: false },
        ...overrides
      }
    }
  })));
  publishStatus();
  await new Promise((resolve) => setTimeout(resolve, 30));
  const ready = await fetch(`${runtime.baseUrl}/v1/broadcast/simulcast`, { headers }).then((response) => response.json());
  assert.equal(ready.state, 'ready');
  assert.equal(ready.ready, true);
  assert.ok(Number.isFinite(Date.parse(ready.statusReportedAt)));
  assert.ok(ready.checks.every((check) => check.ready));

  publishStatus({ lastPreflightAt: new Date(Date.now() - (4 * 60 * 60 * 1000) - 1000).toISOString() });
  await new Promise((resolve) => setTimeout(resolve, 30));
  const expired = await fetch(`${runtime.baseUrl}/v1/broadcast/simulcast`, { headers }).then((response) => response.json());
  assert.equal(expired.preflightReady, false);
  assert.equal(expired.ready, false);
  publishStatus();
  await new Promise((resolve) => setTimeout(resolve, 30));

  const configureCommand = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Simulcast configuration command was not delivered.')), 1000);
    socket.on('message', (data) => {
      const message = JSON.parse(data.toString());
      if (message.kind !== 'command' || message.topic !== 'broadcast.simulcast.configure') return;
      clearTimeout(timeout);
      resolve(message);
    });
  });
  const configured = await fetch(`${runtime.baseUrl}/v1/broadcast/simulcast/configure`, {
    method: 'POST', headers, body: JSON.stringify({ enabled: true, uploadCapacityKbps: 30000 })
  });
  assert.equal(configured.status, 202);
  const configuredBody = await configured.json();
  assert.equal(configuredBody.accepted, true);
  assert.equal((await configureCommand).payload.arguments.uploadCapacityKbps, 30000);

  const nextCommand = (topic) => new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error(`${topic} was not delivered.`)), 1000);
    socket.on('message', (data) => {
      const message = JSON.parse(data.toString());
      if (message.kind !== 'command' || message.topic !== topic) return;
      clearTimeout(timeout);
      resolve(message);
    });
  });
  const startCommand = nextCommand('broadcast.simulcast.start');
  assert.equal((await fetch(`${runtime.baseUrl}/v1/broadcast/simulcast/start`, { method: 'POST', headers, body: JSON.stringify({ recording: true, operatorChecklistAccepted: true }) })).status, 202);
  assert.equal((await startCommand).payload.arguments.recording, true);
  const stopCommand = nextCommand('broadcast.simulcast.stop');
  assert.equal((await fetch(`${runtime.baseUrl}/v1/broadcast/simulcast/stop`, { method: 'POST', headers, body: JSON.stringify({ scope: 'all', force: false }) })).status, 202);
  assert.equal((await stopCommand).payload.arguments.scope, 'all');

  const preflightCommand = nextCommand('broadcast.simulcast.preflight');
  assert.equal((await fetch(`${runtime.baseUrl}/v1/broadcast/simulcast/preflight`, { method: 'POST', headers, body: '{}' })).status, 202);
  await preflightCommand;
  publishStatus({ uploadHeadroomReady: false });
  await new Promise((resolve) => setTimeout(resolve, 30));
  const blocked = await fetch(`${runtime.baseUrl}/v1/broadcast/simulcast/start`, { method: 'POST', headers, body: JSON.stringify({ operatorChecklistAccepted: true }) });
  assert.equal(blocked.status, 409);
});

test('owns the primary Sound Alert catalog, configuration, playback, and emergency stop', async (context) => {
  const dataDirectory = await mkdtemp(path.join(os.tmpdir(), 'tempest-sound-alert-test-'));
  const visualPath = path.join(dataDirectory, 'hype-pulse.png');
  const audioPath = path.join(dataDirectory, 'hype-pulse.mp3');
  const audioBytes = Buffer.from([0x49, 0x44, 0x33, 0x04, 0x00, 0x00]);
  await writeFile(visualPath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  await writeFile(audioPath, audioBytes);
  const playback = [];
  const runtime = await startTempestBridge({
    port: 0,
    dataDirectory,
    soundAlertPlayback(command) { playback.push(command); },
    logger: { info() {}, warn() {}, error() {} }
  });
  context.after(() => runtime.close());
  const headers = { 'Content-Type': 'application/json', 'X-Tempest-Token': runtime.token };

  const catalog = await fetch(`${runtime.baseUrl}/v1/sound-alerts`, { headers }).then((response) => response.json());
  assert.equal(catalog.owner, 'tempest-mainframe-studio');
  assert.equal(catalog.pricing, 'free');
  assert.equal(catalog.alerts.length, 6);
  assert.ok(catalog.alerts.every((alert) => alert.free === true));
  assert.ok(catalog.alerts.every((alert) => alert.warudoEnabled === false));
  assert.ok(catalog.alerts.every((alert) => alert.vtubeStudioEnabled === false));
  assert.equal(catalog.alerts.find((alert) => alert.id === 'sound-alert.hype-pulse').durationMs, 8000);

  const configured = await fetch(`${runtime.baseUrl}/v1/sound-alerts/${encodeURIComponent('sound-alert.hype-pulse')}`, {
    method: 'POST', headers, body: JSON.stringify({
      durationMs: 1000,
      viewerCooldownMs: 5000,
      globalCooldownMs: 1000,
      volume: 0.5,
      audioUri: pathToFileURL(audioPath).href,
      visualUri: pathToFileURL(visualPath).href,
      visualDurationMs: 2000,
      broadcastVisualSource: 'Hype Pulse GIF',
      broadcastEffect: 'glitch',
      broadcastCircuit: 'frame',
      broadcastEffectStrength: 1.25,
      accent: '#22ccff'
    })
  });
  assert.equal(configured.status, 200);
  const configuredAlert = (await configured.json()).alert;
  assert.equal(configuredAlert.volume, 0.5);
  assert.equal(configuredAlert.visualUri, pathToFileURL(visualPath).href);
  assert.equal(configuredAlert.visualDurationMs, 2000);
  assert.equal(configuredAlert.broadcastAudioSource, undefined);
  assert.equal(configuredAlert.broadcastVisualSource, 'Hype Pulse GIF');
  assert.equal(configuredAlert.broadcastEffect, 'glitch');
  assert.equal(configuredAlert.broadcastCircuit, 'frame');
  assert.equal(configuredAlert.broadcastEffectStrength, 1.25);
  assert.equal(configuredAlert.accent, '#22CCFF');

  const triggered = await fetch(`${runtime.baseUrl}/v1/sound-alerts/${encodeURIComponent('sound-alert.hype-pulse')}/trigger`, {
    method: 'POST', headers, body: JSON.stringify({ source: 'studio.operator', eventId: 'hype-pulse-test-1', viewerId: 'operator', simulateMissing: true, bypassCooldown: true })
  });
  assert.equal(triggered.status, 202);
  const result = await triggered.json();
  assert.equal(result.alert.cue, 'sound-alert.hype-pulse');
  assert.equal(result.run.triggerEventId, 'hype-pulse-test-1');
  assert.equal(result.run.actions[0].capability, 'broadcast.reaction.trigger');
  assert.equal(result.run.actions[1].capability, 'broadcast.interaction.show');
  assert.equal(result.run.actions[1].releaseCapability, 'broadcast.interaction.clear');
  assert.equal(result.run.actions.some((action) => action.capability === 'broadcast.audio.play'), false);
  assert.equal(result.run.actions.some((action) => action.capability === 'avatar.performance.apply'), false);
  assert.equal(new Date(result.run.endsAt).getTime() - new Date(result.run.startedAt).getTime(), 1000);
  assert.equal(playback[0].phase, 'play');
  assert.equal(playback[0].alert.audioUri, pathToFileURL(audioPath).href);

  const overlayPage = await fetch(`${runtime.baseUrl}/visual-alerts`);
  assert.equal(overlayPage.status, 200);
  assert.match(overlayPage.headers.get('content-type'), /^text\/html/);
  assert.match(overlayPage.headers.get('content-security-policy'), /media-src 'self' http:\/\/127\.0\.0\.1:\d+ blob:/);
  const overlayMarkup = await overlayPage.text();
  assert.match(overlayMarkup, /Tempest Studio Visual Alerts/);
  assert.match(overlayMarkup, /new URL\("\/visual-alerts\/interactions\/events",location\.href\)/);
  assert.match(overlayMarkup, /eventsAddress\.searchParams\.set\('orientation',orientation\)/);
  assert.match(overlayMarkup, /eventsAddress\.searchParams\.set\('audio',audioEnabled\?'1':'0'\)/);
  assert.match(overlayMarkup, /new EventSource\(eventsAddress\)/);
  assert.match(overlayMarkup, /\/visual-alerts\/audio-status/);
  assert.match(overlayMarkup, /reportAudio\(data,'started','direct'\)/);
  assert.match(overlayMarkup, /reportAudio\(data,'failed','fetch'/);
  assert.match(overlayMarkup, /reportAudio\(data,'failed','web-audio'/);
  assert.match(overlayMarkup, /id="alertAudio"/);
  assert.match(overlayMarkup, /id="alertAudio" preload="auto" autoplay/);
  assert.match(overlayMarkup, /runtimeStopTimer=setTimeout\(stopAudio/);
  assert.match(overlayMarkup, /audioContext\.decodeAudioData/);
  assert.match(overlayMarkup, /fetch\(url,\{cache:'no-store',signal:controller\.signal\}\)/);
  assert.match(overlayMarkup, /URL\.createObjectURL\(new Blob/);
  assert.match(overlayMarkup, /blob media element timed out while starting/);
  assert.match(overlayMarkup, /controller\.abort\(\)/);
  assert.match(overlayMarkup, /audio request timed out/);
  assert.ok(overlayMarkup.indexOf('await playDirectAudio(url,volume)') < overlayMarkup.indexOf('payload=await fetchAudio(url)'), 'OBS-native media playback must run before fetch/decode compatibility fallbacks');
  assert.match(overlayMarkup, /blob media compatibility fallback/);
  assert.match(overlayMarkup, /Web Audio compatibility fallback/);
  assert.match(overlayMarkup, /Tempest alert audio playback failed/);
  const dedicatedAudioOrigin = overlayMarkup.match(/new URL\(data\.audioUrl,"(http:\/\/127\.0\.0\.1:\d+)"\)/)?.[1];
  assert.ok(dedicatedAudioOrigin, 'the Browser Source must receive its dedicated loopback audio origin');
  assert.equal((overlayMarkup.match(/(?:async )?function playAudio\(/g) || []).length, 1);
  assert.match(overlayMarkup, /audio exceeds 100 MB fallback limit/);
  assert.match(overlayMarkup, /response\.body\.getReader\(\)/);
  assert.doesNotMatch(overlayMarkup, /encoded:await response\.arrayBuffer\(\)/);
  assert.match(overlayMarkup, /new Blob\(body\.chunks/);
  assert.match(overlayMarkup, /playWebAudio\(joinAudioBody\(payload\.body\)/);
  assert.equal((overlayMarkup.match(/function speak\(/g) || []).length, 1);
  assert.match(overlayMarkup, /async function playAudio\(data,current\)\{if\(!audioEnabled\|\|orientation==='vertical'/);
  assert.match(overlayMarkup, /id="customStyle"/);
  assert.match(overlayMarkup, /id="placement"/);
  assert.match(overlayMarkup, /speechSynthesis/);
  assert.match(overlayMarkup, /data-layout="media-overlay"/);
  assert.match(overlayMarkup, /id="customHtml"/);
  assert.match(overlayMarkup, /TempestAlertContext/);
  assert.match(overlayMarkup, /Content-Security-Policy/);
  assert.match(overlayMarkup, /media-src 'self' http:\/\/127\.0\.0\.1:\d+ blob:/);
  const overlayScript = overlayMarkup.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  assert.ok(overlayScript);
  assert.doesNotThrow(() => new Function(overlayScript));
  const overlayStatus = await fetch(`${runtime.baseUrl}/v1/visual-alerts`, { headers }).then((response) => response.json());
  assert.equal(overlayStatus.interaction.url, `${runtime.baseUrl}/visual-alerts/interactions`);
  assert.equal(overlayStatus.twitch.url, `${runtime.baseUrl}/visual-alerts/twitch`);
  assert.equal(overlayStatus.vertical.twitchUrl, `${runtime.baseUrl}/visual-alerts/twitch?orientation=vertical`);
  assert.equal(overlayStatus.vertical.interactionUrl, `${runtime.baseUrl}/visual-alerts/interactions?orientation=vertical`);
  assert.equal(overlayStatus.vertical.audio, 'muted');
  assert.equal(overlayStatus.interaction.state, 'showing');
  assert.equal(overlayStatus.twitch.state, 'ready');

  const unifiedPage = await fetch(`${runtime.baseUrl}/unified-stage`);
  assert.equal(unifiedPage.status, 200);
  const unifiedMarkup = await unifiedPage.text();
  assert.match(unifiedMarkup, /Tempest Unified Stage/);
  assert.match(unifiedPage.headers.get('content-security-policy'), /frame-src 'self' http:\/\/127\.0\.0\.1:\* http:\/\/localhost:\* about:/);
  assert.match(unifiedMarkup, /frame\.src='about:blank';frame\.remove\(\)/);
  assert.match(unifiedMarkup, /interactionAlerts:\{path:'\/visual-alerts\/interactions',query:\{orientation,audio:'0'\}/);
  assert.match(unifiedMarkup, /interactiveStage:\{path:'\/interactive-stage',query:\{orientation\},layer:20,host:'alternate'\}/);
  assert.match(unifiedMarkup, /diceOverlay:\{path:'\/dice-overlay',layer:60,host:'alternate'\}/);
  assert.match(unifiedMarkup, /alternateHost=location\.hostname==='localhost'\?'127\.0\.0\.1':'localhost'/);
  const unifiedStatus = await fetch(`${runtime.baseUrl}/v1/unified-stage`, { headers }).then((response) => response.json());
  assert.equal(unifiedStatus.settings.enabled, true);
  assert.equal(unifiedStatus.settings.modules.diceOverlay, false);
  assert.equal(unifiedStatus.interactionAudioUrl, `${runtime.baseUrl}/visual-alerts/interactions?visual=0&audio=1`);
  const updatedUnified = await fetch(`${runtime.baseUrl}/v1/unified-stage/settings`, { method: 'POST', headers, body: JSON.stringify({ enabled: true, modules: { diceOverlay: true, emoteWall: false } }) }).then((response) => response.json());
  assert.equal(updatedUnified.settings.modules.diceOverlay, true);
  assert.equal(updatedUnified.settings.modules.emoteWall, false);
  assert.equal(updatedUnified.settings.modules.discordVoice, true);
  assert.equal(overlayStatus.interaction.activeAlert.name, 'Hype Pulse');
  assert.equal(overlayStatus.interaction.activeAlert.viewerName, 'A viewer');
  assert.equal(overlayStatus.interaction.activeAlert.durationMs, 1000);
  assert.equal(overlayStatus.interaction.activeAlert.maximumRuntimeMs, 1000);
  assert.equal(overlayStatus.interaction.activeAlert.audioUrl, '/visual-alerts/audio/sound-alert.hype-pulse');
  assert.equal(overlayStatus.interaction.activeAlert.audioDurationMs, 1000);
  assert.equal(overlayStatus.interaction.activeAlert.volume, 0.5);
  const visual = await fetch(`${runtime.baseUrl}/visual-alerts/media/${encodeURIComponent('sound-alert.hype-pulse')}`);
  assert.equal(visual.status, 200);
  assert.equal(visual.headers.get('content-type'), 'image/png');
  assert.deepEqual(Buffer.from(await visual.arrayBuffer()), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  const audio = await fetch(`${runtime.baseUrl}/visual-alerts/audio/${encodeURIComponent('sound-alert.hype-pulse')}`);
  assert.equal(audio.status, 200);
  assert.equal(audio.headers.get('content-type'), 'audio/mpeg');
  assert.deepEqual(Buffer.from(await audio.arrayBuffer()), audioBytes);
  const crossOriginAudio = await fetch(`${runtime.baseUrl}/visual-alerts/audio/${encodeURIComponent('sound-alert.hype-pulse')}`, { headers: { Origin: runtime.baseUrl } });
  assert.equal(crossOriginAudio.headers.get('access-control-allow-origin'), runtime.baseUrl);
  const dedicatedAudio = await fetch(`${dedicatedAudioOrigin}/visual-alerts/audio/${encodeURIComponent('sound-alert.hype-pulse')}`, { headers: { Origin: runtime.baseUrl } });
  assert.equal(dedicatedAudio.status, 200);
  assert.equal(dedicatedAudio.headers.get('access-control-allow-origin'), runtime.baseUrl);
  assert.deepEqual(Buffer.from(await dedicatedAudio.arrayBuffer()), audioBytes);
  const audioRange = await fetch(`${runtime.baseUrl}/visual-alerts/audio/${encodeURIComponent('sound-alert.hype-pulse')}`, { headers: { Range: 'bytes=1-3' } });
  assert.equal(audioRange.status, 206);
  assert.equal(audioRange.headers.get('content-range'), `bytes 1-3/${audioBytes.length}`);
  assert.deepEqual(Buffer.from(await audioRange.arrayBuffer()), audioBytes.subarray(1, 4));

  await new Promise((resolve) => setTimeout(resolve, 1050));
  const browserSourceEvents = await fetch(`${runtime.baseUrl}/visual-alerts/interactions/events`);
  assert.equal(browserSourceEvents.status, 200);
  const browserConnectedStatus = await fetch(`${runtime.baseUrl}/v1/visual-alerts`, { headers }).then((response) => response.json());
  assert.equal(browserConnectedStatus.interaction.connectedClients, 1);
  assert.equal(browserConnectedStatus.interaction.connectedAudioClients, 1);
  const browserRouted = await fetch(`${runtime.baseUrl}/v1/sound-alerts/${encodeURIComponent('sound-alert.hype-pulse')}/trigger`, {
    method: 'POST', headers, body: JSON.stringify({ source: 'studio.simulator', eventId: 'hype-pulse-test-browser-audio', viewerId: 'operator', simulateMissing: true, bypassCooldown: true })
  });
  assert.equal(browserRouted.status, 202);
  const browserRoutedResult = await browserRouted.json();
  assert.equal(browserRoutedResult.queued, false);
  assert.equal(browserRoutedResult.queuePosition, 0);
  const unexpectedAudioStarted = await fetch(`${dedicatedAudioOrigin}/visual-alerts/audio-status`, {
    method: 'POST',
    headers: { Origin: runtime.baseUrl, 'Content-Type': 'text/plain' },
    body: JSON.stringify({ runId: 'not-an-active-alert', alertId: 'sound-alert.hype-pulse', output: 'interaction', state: 'started', method: 'direct' })
  });
  assert.equal(unexpectedAudioStarted.status, 409);
  const audioStarted = await fetch(`${dedicatedAudioOrigin}/visual-alerts/audio-status`, {
    method: 'POST',
    headers: { Origin: runtime.baseUrl, 'Content-Type': 'text/plain' },
    body: JSON.stringify({ runId: browserRoutedResult.activeVisualAlert.runId, alertId: 'sound-alert.hype-pulse', output: 'interaction', state: 'started', method: 'direct' })
  });
  assert.equal(audioStarted.status, 204);
  const verifiedAudioDiagnostics = await fetch(`${runtime.baseUrl}/v1/alert-diagnostics`, { headers }).then((response) => response.json());
  assert.equal(verifiedAudioDiagnostics.audioPlayback.pending, 0);
  assert.equal(verifiedAudioDiagnostics.audioPlayback.started, 1);
  assert.equal(verifiedAudioDiagnostics.audioPlayback.failed, 0);
  assert.equal(verifiedAudioDiagnostics.audioPlayback.latest[0].runId, browserRoutedResult.activeVisualAlert.runId);
  assert.equal(verifiedAudioDiagnostics.audioPlayback.latest[0].method, 'direct');
  assert.ok(verifiedAudioDiagnostics.audioPlayback.latest[0].latencyMs >= 0);
  const queuedStatus = await fetch(`${runtime.baseUrl}/v1/alert-queue`, { headers }).then((response) => response.json());
  assert.equal(queuedStatus.active.alertId, 'sound-alert.hype-pulse');
  assert.equal(queuedStatus.waitingCount, 0);
  assert.equal(playback.length, 1, 'connected Browser Source suppresses the duplicate desktop audio copy');
  await browserSourceEvents.body.cancel();
  const separateAudioOverride = await fetch(`${runtime.baseUrl}/v1/sound-alerts/${encodeURIComponent('sound-alert.hype-pulse')}`, {
    method: 'POST', headers, body: JSON.stringify({ broadcastAudioSource: 'Interaction Song' })
  });
  assert.equal(separateAudioOverride.status, 200);
  assert.equal((await separateAudioOverride.json()).alert.broadcastAudioSource, 'Interaction Song');

  const stopped = await fetch(`${runtime.baseUrl}/v1/safety/stop`, { method: 'POST', headers, body: '{}' });
  assert.equal(stopped.status, 200);
  assert.equal((await stopped.json()).clearedQueuedAlerts, 1);
  assert.equal(playback.at(-1).phase, 'stop-all');
  const clearedOverlay = await fetch(`${runtime.baseUrl}/v1/visual-alerts`, { headers }).then((response) => response.json());
  assert.equal(clearedOverlay.state, 'ready');
  assert.equal(clearedOverlay.interaction.activeAlert, undefined);
  assert.equal(clearedOverlay.twitch.activeAlert, undefined);

  const previewed = await fetch(`${runtime.baseUrl}/v1/visual-alerts/${encodeURIComponent('sound-alert.hype-pulse')}/preview`, {
    method: 'POST', headers, body: JSON.stringify({ viewerName: 'Visual Operator' })
  });
  assert.equal(previewed.status, 202);
  const preview = await previewed.json();
  assert.equal(preview.activeAlert.name, 'Hype Pulse');
  assert.equal(preview.activeAlert.viewerName, 'Visual Operator');
  assert.equal(preview.activeAlert.audioUrl, undefined);
  const clearedPreview = await fetch(`${runtime.baseUrl}/v1/visual-alerts/clear`, { method: 'POST', headers, body: '{}' });
  assert.equal(clearedPreview.status, 200);
  assert.equal((await clearedPreview.json()).state, 'ready');

  const interactionPositionPreview = await fetch(`${runtime.baseUrl}/v1/visual-alerts/position-preview`, {
    method: 'POST', headers, body: JSON.stringify({ kind: 'interaction', alertId: 'sound-alert.hype-pulse', viewerName: 'Canvas Operator', sceneName: 'Gameplay', design: { position: 'custom', customPositionX: 50, customPositionY: 50, scenePlacements: [{ sceneName: 'Gameplay', position: 'custom', positionOffsetX: 0, positionOffsetY: 0, customPositionX: 76, customPositionY: 68, scale: 0.9 }] } })
  });
  assert.equal(interactionPositionPreview.status, 202);
  const interactionPositionBody = await interactionPositionPreview.json();
  assert.equal(interactionPositionBody.positioning, true);
  assert.equal(interactionPositionBody.activeAlert.positioning, true);
  assert.equal(interactionPositionBody.activeAlert.audioUrl, undefined);
  assert.equal(interactionPositionBody.activeAlert.design.customPositionX, 76);
  assert.equal(interactionPositionBody.activeAlert.design.customPositionY, 68);
  assert.equal(interactionPositionBody.activeAlert.design.scale, 0.9);
  assert.equal(interactionPositionBody.activeAlert.sceneName, 'Gameplay');
  const clearedInteractionPosition = await fetch(`${runtime.baseUrl}/v1/visual-alerts/position-preview/clear`, { method: 'POST', headers, body: JSON.stringify({ kind: 'interaction' }) });
  assert.equal(clearedInteractionPosition.status, 200);
  assert.equal((await clearedInteractionPosition.json()).interaction.state, 'ready');

  const twitchOverlayPage = await fetch(`${runtime.baseUrl}/visual-alerts/twitch`);
  assert.equal(twitchOverlayPage.status, 200);
  assert.match(await twitchOverlayPage.text(), /new URL\("\/visual-alerts\/twitch\/events",location\.href\)/);
  const verticalTwitchOverlayPage = await fetch(`${runtime.baseUrl}/visual-alerts/twitch?orientation=vertical`);
  const verticalTwitchOverlayMarkup = await verticalTwitchOverlayPage.text();
  assert.equal(verticalTwitchOverlayPage.status, 200);
  assert.match(verticalTwitchOverlayMarkup, /data-orientation="vertical"/);
  assert.match(verticalTwitchOverlayMarkup, /orientation==='vertical'\|\|revision!==current/);
  assert.match(verticalTwitchOverlayMarkup, /Math\.min\(62/);

  const twitchVisualCatalog = await fetch(`${runtime.baseUrl}/v1/visual-alerts/twitch`, { headers }).then((response) => response.json());
  assert.equal(twitchVisualCatalog.alerts.length, 6);
  assert.ok(twitchVisualCatalog.alerts.some((alert) => alert.id === 'twitch.gift-subscription' && alert.variant === 'gift'));
  const configuredTwitchVisual = await fetch(`${runtime.baseUrl}/v1/visual-alerts/twitch/${encodeURIComponent('twitch.cheer')}`, {
    method: 'POST', headers, body: JSON.stringify({
      durationMs: 3000,
      tempest2dEnabled: true,
      tempest2dAction: 'expression:Excited',
      volume: 0.35,
      audioUri: pathToFileURL(audioPath).href,
      visualUri: pathToFileURL(visualPath).href,
      accent: '#9146ff',
      design: {
        preset: 'neon',
        layout: 'media-overlay',
        position: 'custom',
        customPositionX: 73.5,
        customPositionY: 28.25,
        scale: 1.35,
        entranceAnimation: 'glitch',
        exitAnimation: 'slide-right',
        textAnimation: 'typewriter',
        headlineTemplate: '{viewer} sent {amount} Bits!',
        detailTemplate: '{message}',
        showViewerMessage: false,
        fontFamily: 'Impact',
        fontSize: 58,
        eyebrowFontSize: 15,
        detailFontSize: 26,
        messageFontSize: 18,
        textColor: '#ffffff',
        eyebrowTextColor: '#54f2eb',
        messageTextColor: '#ffccdd',
        textPositionX: 48.5,
        textPositionY: 76.25,
        mediaWidth: 1920,
        mediaHeight: 1080,
        mediaScale: 1.2,
        mediaPositionX: 62,
        mediaPositionY: 41,
        mediaOpacity: 0.9,
        soundDelayMs: 500,
        ttsEnabled: true,
        ttsTemplate: '{viewer} cheered {amount} Bits',
        customHtml: '<div class="custom-badge">{amount}</div>',
        customCss: '.name { text-transform: uppercase; }',
        customJavaScript: 'elements.card.dataset.testAmount = variables.amount;',
        scenePlacements: [{ sceneName: 'Starting Soon', position: 'custom', positionOffsetX: 0, positionOffsetY: 0, customPositionX: 18, customPositionY: 24, scale: 0.8 }]
      }
    })
  });
  assert.equal(configuredTwitchVisual.status, 200);
  const configuredTwitchAlert = (await configuredTwitchVisual.json()).alert;
  assert.equal(configuredTwitchAlert.accent, '#9146FF');
  assert.equal(configuredTwitchAlert.tempest2dEnabled, true);
  assert.equal(configuredTwitchAlert.tempest2dAction, 'expression:Excited');
  assert.equal(configuredTwitchAlert.volume, 0.35);
  assert.equal(configuredTwitchAlert.audioUri, pathToFileURL(audioPath).href);
  assert.equal(configuredTwitchAlert.visualUri, pathToFileURL(visualPath).href);
  assert.equal(configuredTwitchAlert.design.preset, 'neon');
  assert.equal(configuredTwitchAlert.design.layout, 'media-overlay');
  assert.equal(configuredTwitchAlert.design.position, 'custom');
  assert.equal(configuredTwitchAlert.design.customPositionX, 73.5);
  assert.equal(configuredTwitchAlert.design.customPositionY, 28.25);
  assert.equal(configuredTwitchAlert.design.scale, 1.35);
  assert.equal(configuredTwitchAlert.design.fontWeight, 800);
  assert.equal(configuredTwitchAlert.design.textPositionX, 48.5);
  assert.equal(configuredTwitchAlert.design.textPositionY, 76.25);
  assert.equal(configuredTwitchAlert.design.mediaWidth, 1920);
  assert.equal(configuredTwitchAlert.design.mediaHeight, 1080);
  assert.equal(configuredTwitchAlert.design.eyebrowFontSize, 15);
  assert.equal(configuredTwitchAlert.design.detailFontSize, 26);
  assert.equal(configuredTwitchAlert.design.messageTextColor, '#FFCCDD');
  assert.equal(configuredTwitchAlert.design.mediaScale, 1.2);
  assert.equal(configuredTwitchAlert.design.mediaPositionX, 62);
  assert.equal(configuredTwitchAlert.design.mediaOpacity, 0.9);
  assert.equal(configuredTwitchAlert.design.customHtml, '<div class="custom-badge">{amount}</div>');
  assert.equal(configuredTwitchAlert.design.customCss, '.name { text-transform: uppercase; }');
  assert.equal(configuredTwitchAlert.design.customJavaScript, 'elements.card.dataset.testAmount = variables.amount;');
  assert.equal(configuredTwitchAlert.design.scenePlacements[0].sceneName, 'Starting Soon');
  assert.equal(configuredTwitchAlert.design.scenePlacements[0].customPositionX, 18);
  const twitchPositionPreview = await fetch(`${runtime.baseUrl}/v1/visual-alerts/position-preview`, {
    method: 'POST', headers, body: JSON.stringify({ kind: 'twitch', alertId: 'twitch.cheer', viewerName: 'Placement Viewer', amount: '250', message: 'Static preview', sceneName: 'Starting Soon', design: { ...configuredTwitchAlert.design, customPositionX: 50, customPositionY: 50 } })
  });
  assert.equal(twitchPositionPreview.status, 202);
  const twitchPositionBody = await twitchPositionPreview.json();
  assert.equal(twitchPositionBody.positioning, true);
  assert.equal(twitchPositionBody.activeAlert.positioning, true);
  assert.equal(twitchPositionBody.activeAlert.audioUrl, undefined);
  assert.equal(twitchPositionBody.activeAlert.variables.viewer, 'Placement Viewer');
  assert.equal(twitchPositionBody.activeAlert.variables.amount, '250');
  assert.equal(twitchPositionBody.activeAlert.design.customPositionX, 18);
  assert.equal(twitchPositionBody.activeAlert.design.customPositionY, 24);
  assert.equal(twitchPositionBody.activeAlert.sceneName, 'Starting Soon');
  const clearedTwitchPosition = await fetch(`${runtime.baseUrl}/v1/visual-alerts/position-preview/clear`, { method: 'POST', headers, body: JSON.stringify({ kind: 'twitch' }) });
  assert.equal(clearedTwitchPosition.status, 200);
  assert.equal((await clearedTwitchPosition.json()).twitch.state, 'ready');
  const configuredVariantResponse = await fetch(`${runtime.baseUrl}/v1/visual-alerts/twitch/${encodeURIComponent('twitch.cheer')}`, {
    method: 'POST', headers, body: JSON.stringify({ alertVariants: [{ schemaVersion: 1, id: 'mega-cheer', name: 'Mega Cheer', enabled: true, priority: 10, condition: { minimumBits: 1000 }, durationMs: 5000, volume: 0.75, audioUri: pathToFileURL(audioPath).href, visualUri: pathToFileURL(visualPath).href, accent: '#FF44AA', design: { ...configuredTwitchAlert.design, preset: 'cinematic' } }] })
  });
  assert.equal(configuredVariantResponse.status, 200);
  const armedForTwitchPreview = await fetch(`${runtime.baseUrl}/v1/safety/arm`, { method: 'POST', headers, body: '{}' });
  assert.equal(armedForTwitchPreview.status, 200);
  const broadcastSocket = new WebSocket(`${runtime.baseUrl.replace('http', 'ws')}/v1/socket?token=${runtime.token}`);
  context.after(() => broadcastSocket.close());
  await new Promise((resolve, reject) => {
    broadcastSocket.once('open', resolve);
    broadcastSocket.once('error', reject);
  });
  broadcastSocket.send(JSON.stringify(createBridgeMessage({
    kind: 'hello',
    source: 'com.tempestmainframe.tempest-broadcast',
    payload: {
      applicationId: 'com.tempestmainframe.tempest-broadcast',
      version: '0.15.0',
      capabilities: ['broadcast.reaction.trigger', 'broadcast.reaction.clear', 'broadcast.status']
    }
  })));
  broadcastSocket.send(JSON.stringify(createBridgeMessage({
    kind: 'publish',
    source: 'com.tempestmainframe.tempest-broadcast',
    topic: 'broadcast.status',
    payload: { ready: true, sourceInventory: { currentScene: 'Starting Soon', scenes: ['Starting Soon', 'Gameplay'] } }
  })));
  const tempest2dSocket = new WebSocket(`${runtime.baseUrl.replace('http', 'ws')}/v1/socket?token=${runtime.token}`);
  context.after(() => tempest2dSocket.close());
  await new Promise((resolve, reject) => {
    tempest2dSocket.once('open', resolve);
    tempest2dSocket.once('error', reject);
  });
  tempest2dSocket.send(JSON.stringify(createBridgeMessage({
    kind: 'hello',
    source: 'com.tempestmainframe.tempest2d',
    payload: {
      applicationId: 'com.tempestmainframe.tempest2d',
      version: '1.0.0',
      capabilities: ['avatar.expression.apply']
    }
  })));
  await new Promise((resolve) => setTimeout(resolve, 20));
  const reactionCommandPromise = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Twitch preview did not send a Broadcast reaction command.')), 1000);
    broadcastSocket.on('message', (data) => {
      const message = JSON.parse(data.toString());
      if (message.kind !== 'command' || message.topic !== 'broadcast.reaction.trigger') return;
      clearTimeout(timeout);
      resolve(message);
    });
  });
  const tempest2dCommandPromise = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Twitch preview did not send a Tempest 2D expression command.')), 1000);
    tempest2dSocket.on('message', (data) => {
      const message = JSON.parse(data.toString());
      if (message.kind !== 'command' || message.topic !== 'avatar.expression.apply') return;
      clearTimeout(timeout);
      resolve(message);
    });
  });
  const twitchPreview = await fetch(`${runtime.baseUrl}/v1/visual-alerts/twitch/${encodeURIComponent('twitch.cheer')}/preview`, { method: 'POST', headers, body: '{}' });
  assert.equal(twitchPreview.status, 202);
  const twitchPreviewBody = await twitchPreview.json();
  const twitchActiveAlert = twitchPreviewBody.activeAlert;
  const reactionCommand = await reactionCommandPromise;
  const tempest2dCommand = await tempest2dCommandPromise;
  assert.equal(twitchActiveAlert.name, '100 Bits');
  assert.equal(twitchActiveAlert.audioUrl, '/visual-alerts/audio/twitch.cheer');
  assert.equal(twitchActiveAlert.mediaUrl, '/visual-alerts/media/twitch.cheer');
  assert.equal(twitchActiveAlert.volume, 0.35);
  assert.equal(twitchActiveAlert.design.entranceAnimation, 'glitch');
  assert.equal(twitchActiveAlert.design.customPositionX, 18);
  assert.equal(twitchActiveAlert.design.customPositionY, 24);
  assert.equal(twitchActiveAlert.design.scale, 0.8);
  assert.equal(twitchActiveAlert.sceneName, 'Starting Soon');
  assert.equal(twitchActiveAlert.variables.amount, '100');
  assert.equal(twitchActiveAlert.variables.viewer, 'Studio Operator');
  assert.equal(twitchPreviewBody.reactionRun.workflowId, 'com.tempestmainframe.workflow.twitch-alert-reaction');
  assert.equal(twitchPreviewBody.reactionRun.actions.length, 2);
  assert.equal(twitchPreviewBody.reactionRun.actions.find((action) => action.capability === 'avatar.expression.apply').state, 'scheduled');
  assert.equal(twitchPreviewBody.reactionRun.actions.find((action) => action.capability === 'broadcast.reaction.trigger').releaseCapability, 'broadcast.reaction.clear');
  assert.equal(reactionCommand.payload.arguments.alertId, 'twitch.cheer');
  assert.equal(reactionCommand.payload.arguments.eventType, 'twitch-alert');
  assert.equal(reactionCommand.payload.arguments.circuit, 'alerts');
  assert.equal(reactionCommand.payload.arguments.effect, 'spectrum');
  assert.equal(reactionCommand.payload.arguments.accent, '#9146FF');
  assert.equal(reactionCommand.payload.arguments.preview, true);
  assert.equal(reactionCommand.payload.lease.durationMs, 3000);
  assert.equal(tempest2dCommand.payload.arguments.tempest2dAction, 'expression:Excited');
  assert.equal(tempest2dCommand.payload.arguments.alertId, 'twitch.cheer');
  assert.equal(tempest2dCommand.payload.lease.durationMs, 3000);
  const ignoredPositionClear = await fetch(`${runtime.baseUrl}/v1/visual-alerts/position-preview/clear`, { method: 'POST', headers, body: JSON.stringify({ kind: 'twitch' }) });
  assert.equal(ignoredPositionClear.status, 200);
  assert.equal((await ignoredPositionClear.json()).twitch.activeAlert.runId, twitchActiveAlert.runId, 'closing positioning mode must not clear a real alert that replaced it');
  const variantPreview = await fetch(`${runtime.baseUrl}/v1/visual-alerts/twitch/${encodeURIComponent('twitch.cheer')}/preview`, { method: 'POST', headers, body: JSON.stringify({ variantId: 'mega-cheer' }) });
  assert.equal(variantPreview.status, 202);
  const variantActiveAlert = (await variantPreview.json()).activeAlert;
  assert.equal(variantActiveAlert.name, '1000 Bits');
  assert.equal(variantActiveAlert.mediaUrl, '/visual-alerts/media/twitch.cheer?variant=mega-cheer');
  assert.equal(variantActiveAlert.audioUrl, '/visual-alerts/audio/twitch.cheer?variant=mega-cheer');
  assert.equal(variantActiveAlert.design.preset, 'cinematic');
  assert.equal((await fetch(`${runtime.baseUrl}${variantActiveAlert.mediaUrl}`)).status, 200);
  assert.equal((await fetch(`${runtime.baseUrl}${variantActiveAlert.audioUrl}`)).status, 200);
  const splitOverlayStatus = await fetch(`${runtime.baseUrl}/v1/visual-alerts`, { headers }).then((response) => response.json());
  assert.equal(splitOverlayStatus.interaction.state, 'ready');
  assert.equal(splitOverlayStatus.twitch.state, 'showing');
  assert.equal(splitOverlayStatus.twitch.activeAlert.alertId, 'twitch.cheer');
  const alertHistory = await fetch(`${runtime.baseUrl}/v1/alert-history`, { headers }).then((response) => response.json());
  assert.ok(alertHistory.records.some((record) => record.alertId === 'twitch.cheer' && record.preview && record.state === 'completed'));
  const alertDiagnostics = await fetch(`${runtime.baseUrl}/v1/alert-diagnostics`, { headers }).then((response) => response.json());
  assert.equal(alertDiagnostics.configured.unavailableAssets, 0);
  assert.ok(alertDiagnostics.configured.assignedAssets >= 3);
  const twitchAudio = await fetch(`${runtime.baseUrl}/visual-alerts/audio/${encodeURIComponent('twitch.cheer')}`);
  assert.equal(twitchAudio.status, 200);
  assert.equal(twitchAudio.headers.get('content-type'), 'audio/mpeg');
  assert.deepEqual(Buffer.from(await twitchAudio.arrayBuffer()), audioBytes);

  const chatPage = await fetch(`${runtime.baseUrl}/chat-overlay`);
  assert.equal(chatPage.status, 200);
  assert.match(await chatPage.text(), /Tempest Studio Chat Overlay/);
  const chatSettings = await fetch(`${runtime.baseUrl}/v1/chat-overlay/settings`, {
    method: 'POST', headers, body: JSON.stringify({ position: 'right', maxMessages: 4, messageDurationMs: 5000, showRoles: false, accent: '#22ccff', backgroundOpacity: 0.75 })
  });
  assert.equal(chatSettings.status, 200);
  assert.equal((await chatSettings.json()).settings.position, 'right');
  const chatPreview = await fetch(`${runtime.baseUrl}/v1/chat-overlay/preview`, { method: 'POST', headers, body: '{}' });
  assert.equal(chatPreview.status, 202);
  assert.match((await chatPreview.json()).message.text, /chat overlay is online/i);
  const chatStatus = await fetch(`${runtime.baseUrl}/v1/chat-overlay`, { headers }).then((response) => response.json());
  assert.equal(chatStatus.messageCount, 1);
  assert.equal(chatStatus.settings.accent, '#22CCFF');
  assert.equal((await fetch(`${runtime.baseUrl}/v1/chat-overlay/clear`, { method: 'POST', headers, body: '{}' })).status, 200);

  const pollOverlayPage = await fetch(`${runtime.baseUrl}/poll-overlay`);
  assert.equal(pollOverlayPage.status, 200);
  const pollOverlayMarkup = await pollOverlayPage.text();
  assert.match(pollOverlayMarkup, /Tempest Studio Poll Overlay/);
  assert.match(pollOverlayMarkup, /poll-overlay\/status/);
  assert.doesNotMatch(pollOverlayMarkup, /innerHTML/);
  const pollOverlayScript = pollOverlayMarkup.match(/<script>\(\(\)=>\{([\s\S]+)\}\)\(\);<\/script>/)?.[1];
  assert.ok(pollOverlayScript);
  assert.doesNotThrow(() => new Function(pollOverlayScript));
  const idlePollOverlay = await fetch(`${runtime.baseUrl}/poll-overlay/status`).then((response) => response.json());
  assert.equal(idlePollOverlay.poll.state, 'idle');
  const startedPoll = await fetch(`${runtime.baseUrl}/v1/chatbot/poll/start`, { method: 'POST', headers, body: JSON.stringify({ question: 'Choose the next scene', options: ['Moon base', 'Storm deck', 'Deep space'] }) });
  assert.equal(startedPoll.status, 200);
  const activePollOverlay = await fetch(`${runtime.baseUrl}/poll-overlay/status`).then((response) => response.json());
  assert.equal(activePollOverlay.poll.state, 'active');
  assert.equal(activePollOverlay.poll.question, 'Choose the next scene');
  assert.deepEqual(activePollOverlay.poll.options.map((option) => option.label), ['Moon base', 'Storm deck', 'Deep space']);
  const chatbotWithOverlay = await fetch(`${runtime.baseUrl}/v1/chatbot`, { headers }).then((response) => response.json());
  assert.equal(chatbotWithOverlay.pollOverlay.url, `${runtime.baseUrl}/poll-overlay`);
  assert.equal((await fetch(`${runtime.baseUrl}/v1/chatbot/poll/stop`, { method: 'POST', headers, body: '{}' })).status, 200);
  assert.equal((await fetch(`${runtime.baseUrl}/poll-overlay/status`).then((response) => response.json())).poll.state, 'closed');
  assert.equal((await fetch(`${runtime.baseUrl}/v1/chatbot/poll`, { method: 'DELETE', headers })).status, 200);
  assert.equal((await fetch(`${runtime.baseUrl}/poll-overlay/status`).then((response) => response.json())).poll.state, 'idle');

  const emoteWallPage = await fetch(`${runtime.baseUrl}/emote-wall`);
  assert.equal(emoteWallPage.status, 200);
  const emoteWallMarkup = await emoteWallPage.text();
  assert.match(emoteWallMarkup, /Tempest Studio Emote Wall/);
  assert.match(emoteWallMarkup, /new EventSource\('\/emote-wall\/events'\)/);
  const emoteSettings = await fetch(`${runtime.baseUrl}/v1/emote-wall/settings`, {
    method: 'POST', headers, body: JSON.stringify({ enabled: true, maxActive: 12, lifetimeMs: 6000, sizePx: 120, speed: 140, includeAnimated: true, includeGifs: false })
  });
  assert.equal(emoteSettings.status, 200);
  assert.equal((await emoteSettings.json()).settings.maxActive, 12);
  const emotePreview = await fetch(`${runtime.baseUrl}/v1/emote-wall/preview`, { method: 'POST', headers, body: '{}' });
  assert.equal(emotePreview.status, 202);
  assert.equal((await emotePreview.json()).items.length, 2);
  const emoteStatus = await fetch(`${runtime.baseUrl}/v1/emote-wall`, { headers }).then((response) => response.json());
  assert.equal(emoteStatus.activeCount, 2);
  assert.equal(emoteStatus.settings.sizePx, 120);
  assert.equal((await fetch(`${runtime.baseUrl}/v1/emote-wall/clear`, { method: 'POST', headers, body: '{}' })).status, 200);

  const discordPage = await fetch(`${runtime.baseUrl}/discord-voice`);
  assert.equal(discordPage.status, 200);
  const discordHtml = await discordPage.text();
  assert.match(discordHtml, /Tempest Discord Voice Overlay/);
  assert.match(discordHtml, /const cards=new Map\(\)/);
  assert.match(discordHtml, /image\.dataset\.source!==src/);
  assert.match(discordHtml, /function autoPosition\(index,total,layout\)/);
  assert.match(discordHtml, /#stage\.bottom-left/);
  assert.match(discordHtml, /#stage\.corners/);
  assert.doesNotMatch(discordHtml, /stage\.innerHTML/);
  const discordScript = discordHtml.match(/<script>\(\(\)=>\{([\s\S]+)\}\)\(\);<\/script>/)?.[1];
  assert.ok(discordScript);
  assert.doesNotThrow(() => new Function(discordScript));
  const discordSettings = await fetch(`${runtime.baseUrl}/v1/discord-voice/settings`, { method: 'POST', headers, body: JSON.stringify({ enabled: true, layout: 'manual', avatarSize: 144, gap: 18, showNames: true, showStatusIcons: true, hideSelf: false, hideBots: true, inactiveOpacity: 0.65, speakingScale: 1.12, speakingAccent: '#aa55ff', transitionMs: 160 }) });
  assert.equal(discordSettings.status, 200);
  assert.equal((await discordSettings.json()).settings.speakingAccent, '#AA55FF');
  for (const layout of ['horizontal', 'bottom-left', 'bottom-right', 'top-center', 'vertical-left', 'vertical', 'grid', 'corners', 'arc', 'manual']) {
    const response = await fetch(`${runtime.baseUrl}/v1/discord-voice/settings`, { method: 'POST', headers, body: JSON.stringify({ layout }) });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).settings.layout, layout);
  }
  const discordState = await fetch(`${runtime.baseUrl}/v1/discord-voice/state`, { method: 'POST', headers, body: JSON.stringify({ connected: true, channelId: 'voice-1', channelName: 'Creator Lounge', guildName: 'Test Server', participants: [{ id: 'user-1', username: 'guest', displayName: 'Guest', bot: false, self: false, mute: false, deaf: false, speaking: false }] }) });
  assert.equal(discordState.status, 200);
  const rememberedState = await discordState.json();
  assert.equal(rememberedState.guests[0].inChannel, true);
  assert.equal(rememberedState.profiles[0].discordDisplayName, 'Guest');
  assert.equal(rememberedState.profiles[0].lastChannelName, 'Creator Lounge');
  const savedDiscordLibrary = JSON.parse(await readFile(path.join(dataDirectory, 'discord-voice-overlay.json'), 'utf8'));
  assert.equal(savedDiscordLibrary.profiles[0].userId, 'user-1');
  assert.equal(savedDiscordLibrary.profiles[0].lastSeenAt, rememberedState.profiles[0].lastSeenAt);
  const discordProfile = await fetch(`${runtime.baseUrl}/v1/discord-voice/profiles/user-1`, { method: 'POST', headers, body: JSON.stringify({ idleUri: pathToFileURL(visualPath).href, speakingUri: pathToFileURL(visualPath).href, muteUri: pathToFileURL(visualPath).href, deafenUri: pathToFileURL(visualPath).href, visible: true, order: 2, accent: '#22ccff', positionX: 27.5, positionY: 73.2 }) });
  assert.equal(discordProfile.status, 200);
  const savedDiscordProfile = (await discordProfile.json()).profile;
  assert.equal(savedDiscordProfile.accent, '#22CCFF');
  assert.equal(savedDiscordProfile.positionX, 27.5);
  assert.equal(savedDiscordProfile.positionY, 73.2);
  assert.equal((await fetch(`${runtime.baseUrl}/discord-voice/media/user-1/idle`)).status, 200);
  assert.equal((await fetch(`${runtime.baseUrl}/discord-voice/media/user-1/mute`)).status, 200);
  assert.equal((await fetch(`${runtime.baseUrl}/discord-voice/media/user-1/deafen`)).status, 200);
  assert.equal((await fetch(`${runtime.baseUrl}/v1/discord-voice/speaking`, { method: 'POST', headers, body: JSON.stringify({ userId: 'user-1', speaking: true }) })).status, 202);
  let discordStatus = await fetch(`${runtime.baseUrl}/v1/discord-voice`, { headers }).then((response) => response.json());
  assert.equal(discordStatus.state, 'connected');
  assert.equal(discordStatus.participants[0].speaking, true);
  assert.equal(discordStatus.participants[0].idleAssigned, true);
  assert.equal(discordStatus.participants[0].muteAssigned, true);
  assert.equal(discordStatus.participants[0].deafenAssigned, true);
  assert.equal(discordStatus.participants[0].positionX, 27.5);
  assert.equal(discordStatus.savedGuestCount, 1);
  assert.equal((await fetch(`${runtime.baseUrl}/v1/discord-voice/profiles/user-1/reset`, { method: 'POST', headers, body: '{}' })).status, 200);
  discordStatus = await fetch(`${runtime.baseUrl}/v1/discord-voice/state`, { method: 'POST', headers, body: JSON.stringify({ connected: true, channelId: 'voice-1', channelName: 'Creator Lounge', guildName: 'Test Server', participants: [] }) }).then((response) => response.json());
  assert.equal(discordStatus.participants.length, 0);
  assert.equal(discordStatus.guests.find((guest) => guest.id === 'user-1').inChannel, false);
  assert.equal(discordStatus.profiles.find((profile) => profile.userId === 'user-1').idleUri, undefined);
  assert.equal(discordStatus.profiles.find((profile) => profile.userId === 'user-1').muteUri, undefined);
  const offlineUserId = '123456789012345678';
  assert.equal((await fetch(`${runtime.baseUrl}/v1/discord-voice/profiles/${offlineUserId}`, { method: 'POST', headers, body: '{}' })).status, 200);
  discordStatus = await fetch(`${runtime.baseUrl}/v1/discord-voice`, { headers }).then((response) => response.json());
  assert.equal(discordStatus.guests.find((guest) => guest.id === offlineUserId).displayName, 'Discord user …5678');
  assert.equal(discordStatus.guests.find((guest) => guest.id === offlineUserId).inChannel, false);
  assert.equal((await fetch(`${runtime.baseUrl}/v1/discord-voice/profiles/${offlineUserId}`, { method: 'DELETE', headers })).status, 200);
  discordStatus = await fetch(`${runtime.baseUrl}/v1/discord-voice/preview`, { method: 'POST', headers, body: '{}' }).then((response) => response.json());
  assert.equal(discordStatus.state, 'preview');
  assert.equal(discordStatus.participants.length, 3);
  assert.equal((await fetch(`${runtime.baseUrl}/v1/discord-voice/clear`, { method: 'POST', headers, body: '{}' })).status, 200);
});

test('creates, persists, protects, and removes custom Interaction and Twitch Alerts', async () => {
  const dataDirectory = await mkdtemp(path.join(os.tmpdir(), 'tempest-custom-alert-test-'));
  const packedAudioPath = path.join(dataDirectory, 'packed-alert.mp3');
  const packedVisualPath = path.join(dataDirectory, 'packed-alert.gif');
  await writeFile(packedAudioPath, Buffer.from([0x49, 0x44, 0x33, 0x04]));
  await writeFile(packedVisualPath, Buffer.from('GIF89a', 'ascii'));
  let runtime = await startTempestBridge({ port: 0, dataDirectory, logger: { info() {}, warn() {}, error() {} } });
  let headers = { 'Content-Type': 'application/json', 'X-Tempest-Token': runtime.token };

  const interactionCreated = await fetch(`${runtime.baseUrl}/v1/sound-alerts`, {
    method: 'POST', headers, body: JSON.stringify({
      id: 'sound-alert.moonlight-dance',
      cue: 'sound-alert.moonlight-dance',
      name: 'Moonlight Dance',
      durationMs: 11000,
      visualDurationMs: 7000,
      viewerCooldownMs: 45000,
      globalCooldownMs: 11000,
      interactionCategory: 'gif',
      placementMode: 'viewer',
      accessMode: 'specific-viewers',
      allowedViewerIds: ['778899'],
      blockedViewerIds: ['998877'],
      hideWhenLocked: true,
      audioUri: pathToFileURL(packedAudioPath).href,
      visualUri: pathToFileURL(packedVisualPath).href,
      accent: '#123abc'
    })
  });
  assert.equal(interactionCreated.status, 201);
  const interactionAlert = (await interactionCreated.json()).alert;
  assert.equal(interactionAlert.custom, true);
  assert.equal(interactionAlert.free, true);
  assert.equal(interactionAlert.accent, '#123ABC');
  assert.equal(interactionAlert.interactionCategory, 'gif');
  assert.equal(interactionAlert.placementMode, 'viewer');
  assert.equal(interactionAlert.accessMode, 'specific-viewers');
  assert.deepEqual(interactionAlert.allowedViewerIds, ['778899']);
  assert.deepEqual(interactionAlert.blockedViewerIds, ['998877']);
  assert.equal(interactionAlert.hideWhenLocked, true);
  assert.equal(interactionAlert.warudoEnabled, false);
  assert.equal(interactionAlert.vtubeStudioEnabled, false);
  assert.equal(interactionAlert.tempest2dEnabled, false);
  assert.equal(interactionAlert.tempest2dAction, '');
  assert.equal(interactionAlert.design.position, 'custom');
  assert.equal(interactionAlert.audioUri, pathToFileURL(packedAudioPath).href);
  assert.equal(interactionAlert.visualUri, pathToFileURL(packedVisualPath).href);

  const overlayOnlyTrigger = await fetch(`${runtime.baseUrl}/v1/sound-alerts/${encodeURIComponent(interactionAlert.id)}/trigger`, {
    method: 'POST', headers, body: JSON.stringify({ source: 'studio.operator', viewerName: 'Test Operator', bypassCooldown: true })
  });
  assert.equal(overlayOnlyTrigger.status, 202);
  const overlayOnlyRun = (await overlayOnlyTrigger.json()).run;
  assert.equal(overlayOnlyRun.actions.some((action) => action.capability === 'avatar.performance.apply'), false);

  const interactionUpdated = await fetch(`${runtime.baseUrl}/v1/sound-alerts/${encodeURIComponent(interactionAlert.id)}`, {
    method: 'POST', headers, body: JSON.stringify({
      warudoEnabled: true,
      vtubeStudioEnabled: true,
      vtubeStudioHotkey: 'hotkey-dance',
      tempest2dEnabled: true,
      tempest2dAction: 'expression:Happy',
      design: { ...interactionAlert.design, position: 'custom', customPositionX: 27.5, customPositionY: 41.25, scale: 1.2 }
    })
  });
  assert.equal(interactionUpdated.status, 200);
  const updatedInteractionAlert = (await interactionUpdated.json()).alert;
  assert.equal(updatedInteractionAlert.warudoEnabled, true);
  assert.equal(updatedInteractionAlert.vtubeStudioEnabled, true);
  assert.equal(updatedInteractionAlert.vtubeStudioHotkey, 'hotkey-dance');
  assert.equal(updatedInteractionAlert.tempest2dEnabled, true);
  assert.equal(updatedInteractionAlert.tempest2dAction, 'expression:Happy');
  assert.equal(updatedInteractionAlert.design.customPositionX, 27.5);
  assert.equal(updatedInteractionAlert.design.customPositionY, 41.25);

  const duplicateInteraction = await fetch(`${runtime.baseUrl}/v1/sound-alerts`, {
    method: 'POST', headers, body: JSON.stringify({ id: interactionAlert.id, cue: interactionAlert.cue, name: 'Duplicate' })
  });
  assert.equal(duplicateInteraction.status, 400);

  const twitchCreated = await fetch(`${runtime.baseUrl}/v1/visual-alerts/twitch`, {
    method: 'POST', headers, body: JSON.stringify({ id: 'twitch.stream-online', topic: 'channel.stream.online', name: 'Stream Online', tempest2dEnabled: true, tempest2dAction: 'expression:Happy', durationMs: 8000, volume: 0.6, audioUri: pathToFileURL(packedAudioPath).href, visualUri: pathToFileURL(packedVisualPath).href, accent: '#ff8800' })
  });
  assert.equal(twitchCreated.status, 201);
  const twitchAlert = (await twitchCreated.json()).alert;
  assert.equal(twitchAlert.custom, true);
  assert.equal(twitchAlert.topic, 'channel.stream.online');
  assert.equal(twitchAlert.tempest2dEnabled, true);
  assert.equal(twitchAlert.tempest2dAction, 'expression:Happy');
  assert.equal(twitchAlert.audioUri, pathToFileURL(packedAudioPath).href);
  assert.equal(twitchAlert.visualUri, pathToFileURL(packedVisualPath).href);

  const duplicateTopic = await fetch(`${runtime.baseUrl}/v1/visual-alerts/twitch`, {
    method: 'POST', headers, body: JSON.stringify({ id: 'twitch.also-online', topic: 'channel.stream.online', name: 'Also Online' })
  });
  assert.equal(duplicateTopic.status, 400);

  await runtime.close();
  runtime = await startTempestBridge({ port: 0, dataDirectory, logger: { info() {}, warn() {}, error() {} } });
  headers = { 'Content-Type': 'application/json', 'X-Tempest-Token': runtime.token };
  try {
    const interactions = await fetch(`${runtime.baseUrl}/v1/sound-alerts`, { headers }).then((response) => response.json());
    assert.ok(interactions.alerts.some((alert) => alert.id === interactionAlert.id && alert.custom && alert.warudoEnabled && alert.vtubeStudioEnabled && alert.vtubeStudioHotkey === 'hotkey-dance' && alert.design.customPositionX === 27.5));
    assert.ok(interactions.alerts.some((alert) => alert.id === interactionAlert.id && alert.custom && alert.warudoEnabled && alert.tempest2dEnabled && alert.tempest2dAction === 'expression:Happy' && alert.design.customPositionX === 27.5));
    const twitchAlerts = await fetch(`${runtime.baseUrl}/v1/visual-alerts/twitch`, { headers }).then((response) => response.json());
    assert.ok(twitchAlerts.alerts.some((alert) => alert.id === twitchAlert.id && alert.custom && alert.tempest2dEnabled && alert.tempest2dAction === 'expression:Happy'));

    const protectedBundled = await fetch(`${runtime.baseUrl}/v1/sound-alerts/${encodeURIComponent('sound-alert.hype-pulse')}`, { method: 'DELETE', headers });
    assert.equal(protectedBundled.status, 400);
    assert.equal((await fetch(`${runtime.baseUrl}/v1/sound-alerts/${encodeURIComponent(interactionAlert.id)}`, { method: 'DELETE', headers })).status, 200);
    assert.equal((await fetch(`${runtime.baseUrl}/v1/visual-alerts/twitch/${encodeURIComponent(twitchAlert.id)}`, { method: 'DELETE', headers })).status, 200);
  } finally {
    await runtime.close();
  }
});

test('runs simulated workflows, expires leases, and exposes the safety control', async (context) => {
  const dataDirectory = await mkdtemp(path.join(os.tmpdir(), 'tempest-workflow-test-'));
  const runtime = await startTempestBridge({ port: 0, dataDirectory, logger: { info() {}, warn() {}, error() {} } });
  context.after(() => runtime.close());
  const headers = { 'Content-Type': 'application/json', 'X-Tempest-Token': runtime.token };
  const workflow = {
    schemaVersion: 1,
    id: 'com.tempestmainframe.workflow.test-pulse',
    name: 'Test Pulse',
    enabled: true,
    trigger: { type: 'viewer.interaction', action: 'tempest.test-pulse' },
    cooldowns: { viewerMs: 50, effectMs: 50, globalMs: 0 },
    maximumConcurrent: 1,
    actions: [{
      id: 'pulse',
      name: 'Pulse visual',
      target: 'com.tempestmainframe.data-horizon',
      capability: 'scene.visualization.activate',
      lease: { durationMs: 25 }
    }]
  };

  const registered = await fetch(`${runtime.baseUrl}/v1/workflows`, {
    method: 'POST', headers, body: JSON.stringify(workflow)
  });
  assert.equal(registered.status, 201);

  const triggered = await fetch(`${runtime.baseUrl}/v1/interactions`, {
    method: 'POST', headers, body: JSON.stringify({
      action: 'tempest.test-pulse',
      source: 'studio.simulator',
      eventId: 'simulator-event-1',
      viewerId: 'test-viewer',
      simulateMissing: true,
      bypassCooldown: true
    })
  });
  assert.equal(triggered.status, 202);
  const triggeredBody = await triggered.json();
  assert.equal(triggeredBody.run.state, 'running');

  const replayed = await fetch(`${runtime.baseUrl}/v1/interactions`, {
    method: 'POST', headers, body: JSON.stringify({
      action: 'tempest.test-pulse',
      source: 'studio.simulator',
      eventId: 'simulator-event-1',
      viewerId: 'test-viewer',
      simulateMissing: true,
      bypassCooldown: true
    })
  });
  assert.equal(replayed.status, 202);
  assert.equal((await replayed.json()).run.id, triggeredBody.run.id);

  await new Promise((resolve) => setTimeout(resolve, 80));
  const runs = await fetch(`${runtime.baseUrl}/v1/runs`, { headers }).then((response) => response.json());
  assert.equal(runs.runs[0].state, 'completed');
  assert.equal(runs.runs[0].actions[0].state, 'released');
  assert.equal(runs.runs[0].actions[0].delivery, 'simulated');

  const events = await fetch(`${runtime.baseUrl}/v1/events`, { headers }).then((response) => response.json());
  assert.ok(events.events.some((event) => event.type === 'workflow.action.released'));
  assert.ok(events.events.some((event) => event.type === 'workflow.completed'));

  const twitchEvent = {
    schemaVersion: 1,
    id: 'extension-event-1',
    topic: 'viewer.interaction.requested',
    occurredAt: new Date().toISOString(),
    source: 'twitch',
    channel: { id: 'channel-1', login: 'tempest' },
    viewer: { id: 'viewer-1', displayName: 'Test Viewer' },
    payload: { action: 'tempest.test-pulse' }
  };
  const twitchTrigger = await fetch(`${runtime.baseUrl}/v1/integrations/twitch/events`, {
    method: 'POST', headers, body: JSON.stringify(twitchEvent)
  });
  assert.equal(twitchTrigger.status, 202);
  assert.equal((await twitchTrigger.json()).run.triggerEventId, twitchEvent.id);

  const duplicate = await fetch(`${runtime.baseUrl}/v1/integrations/twitch/events`, {
    method: 'POST', headers, body: JSON.stringify(twitchEvent)
  });
  assert.equal(duplicate.status, 200);
  assert.deepEqual(await duplicate.json(), { accepted: false, duplicate: true, eventId: twitchEvent.id });

  const twitchStatus = await fetch(`${runtime.baseUrl}/v1/integrations/twitch`, { headers }).then((response) => response.json());
  assert.equal(twitchStatus.owner, 'tempest-mainframe-studio');
  assert.equal(twitchStatus.acceptedEvents, 1);
  assert.equal(twitchStatus.duplicateEvents, 1);

  const soundAlert = await fetch(`${runtime.baseUrl}/v1/integrations/twitch/events`, {
    method: 'POST', headers, body: JSON.stringify({
      ...twitchEvent,
      id: 'sound-alert-event-1',
      payload: { action: 'tempest.sound-alert.performance', cue: 'song-branch-01', durationMs: 1000, intensity: 0.75 }
    })
  });
  assert.equal(soundAlert.status, 202);
  const soundRun = (await soundAlert.json()).run;
  assert.equal(soundRun.actions.length, 3);
  assert.equal(soundRun.actions[0].capability, 'avatar.performance.apply');
  assert.equal(soundRun.actions[1].capability, 'avatar.performance.apply');
  assert.equal(soundRun.actions[1].state, 'scheduled');
  assert.equal(soundRun.actions[2].releaseCapability, 'broadcast.reaction.clear');
  assert.equal(new Date(soundRun.endsAt).getTime() - new Date(soundRun.startedAt).getTime(), 1000);

  const unmappedCheer = await fetch(`${runtime.baseUrl}/v1/integrations/twitch/events`, {
    method: 'POST', headers, body: JSON.stringify({
      ...twitchEvent,
      id: 'unmapped-cheer-event-1',
      topic: 'viewer.cheer.received',
      payload: { bits: 100 }
    })
  });
  assert.equal(unmappedCheer.status, 202);
  assert.equal(Object.hasOwn(await unmappedCheer.json(), 'run'), false);
  const cheerOverlay = await fetch(`${runtime.baseUrl}/v1/visual-alerts`, { headers }).then((response) => response.json());
  assert.equal(cheerOverlay.twitch.activeAlert.alertId, 'twitch.cheer');
  assert.equal(cheerOverlay.twitch.activeAlert.name, '100 Bits');
  const chatMessage = await fetch(`${runtime.baseUrl}/v1/integrations/twitch/events`, {
    method: 'POST', headers, body: JSON.stringify({
      ...twitchEvent,
      id: 'chat-overlay-event-1',
      topic: 'viewer.chat.message',
      viewer: { id: 'viewer-1', displayName: 'Overlay Viewer', roles: ['subscriber'] },
      payload: {
        messageId: 'chat-overlay-message-1',
        text: '<b>This stays text</b> Kappa',
        fragments: [{ type: 'emote', text: 'Kappa', emote: { id: '25', format: ['static'] } }]
      }
    })
  });
  assert.equal(chatMessage.status, 202);
  const chatOverlayStatus = await fetch(`${runtime.baseUrl}/v1/chat-overlay`, { headers }).then((response) => response.json());
  assert.equal(chatOverlayStatus.messages.at(-1).viewerName, 'Overlay Viewer');
  assert.equal(chatOverlayStatus.messages.at(-1).text, '<b>This stays text</b> Kappa');
  const emoteWallStatus = await fetch(`${runtime.baseUrl}/v1/emote-wall`, { headers }).then((response) => response.json());
  assert.equal(emoteWallStatus.items.at(-1).name, 'Kappa');
  assert.match(emoteWallStatus.items.at(-1).url, /emoticons\/v2\/25\/static\/dark\/3\.0/);

  const cheerWorkflow = {
    ...workflow,
    id: 'com.tempestmainframe.workflow.explicit-cheer',
    name: 'Explicit Cheer Mapping',
    trigger: { type: 'twitch.cheer', action: 'tempest.explicit-cheer' },
    actions: [{
      id: 'cheer',
      name: 'Mapped cheer',
      target: 'com.tempestmainframe.tempest-broadcast',
      capability: 'broadcast.audio.play'
    }]
  };
  assert.equal((await fetch(`${runtime.baseUrl}/v1/workflows`, { method: 'POST', headers, body: JSON.stringify(cheerWorkflow) })).status, 201);
  const mappedCheer = await fetch(`${runtime.baseUrl}/v1/integrations/twitch/events`, {
    method: 'POST', headers, body: JSON.stringify({
      ...twitchEvent,
      id: 'cheer-event-1',
      topic: 'viewer.cheer.received',
      payload: { bits: 100, action: 'tempest.explicit-cheer' }
    })
  });
  assert.equal(mappedCheer.status, 202);
  assert.equal((await mappedCheer.json()).run.source, 'twitch.cheer');

  const stopped = await fetch(`${runtime.baseUrl}/v1/safety/stop`, {
    method: 'POST', headers, body: JSON.stringify({ reason: 'Automated test' })
  }).then((response) => response.json());
  assert.equal(stopped.armed, false);

  const blocked = await fetch(`${runtime.baseUrl}/v1/workflows/${encodeURIComponent(workflow.id)}/trigger`, {
    method: 'POST', headers, body: JSON.stringify({ source: 'studio.simulator', simulateMissing: true, bypassCooldown: true })
  });
  assert.equal(blocked.status, 400);

  const armed = await fetch(`${runtime.baseUrl}/v1/safety/arm`, { method: 'POST', headers }).then((response) => response.json());
  assert.equal(armed.armed, true);
});

test('live EventSub redemptions execute mapped actions once and report outcomes alongside free previews', async (context) => {
  const { TwitchIntegrationGateway, normalizeTwitchEventSubNotification } = require('../dist/twitch-integration');
  const original = TwitchIntegrationGateway.prototype.initialize;
  let deliver;
  context.mock.method(TwitchIntegrationGateway.prototype, 'initialize', async function () {
    await original.call(this);
    deliver = this.options.onEvent;
  });
  context.mock.method(TwitchIntegrationGateway.prototype, 'connectionAuthorization', () => ({ channelId: '123', channelLogin: 'streamer', clientId: 'testclient' }));
  const dataDirectory = await mkdtemp(path.join(os.tmpdir(), 'tempest-live-rewards-'));
  const runtime = await startTempestBridge({ port: 0, dataDirectory, logger: { info() {}, warn() {}, error() {} } });
  context.after(() => runtime.close());
  const headers = { 'Content-Type': 'application/json', 'X-Tempest-Token': runtime.token };
  const base = runtime.baseUrl + '/v1/integrations/twitch/rewards';
  const post = (route, body) => fetch(base + route, { method: 'POST', headers, body: JSON.stringify({ channelId: '123', ...body }) });
  assert.equal((await post('/mapping', { rewardId: 'reward-1', action: 'sound-alert.hype-pulse' })).status, 200);
  const twitch = { id: 'redemption-1', broadcaster_user_id: '123', user_id: '456', user_name: 'Luna', reward: { id: 'reward-1', title: 'Pulse', cost: 100 } };
  for (const id of ['message-1', 'message-2']) {
    await deliver(normalizeTwitchEventSubNotification('channel.channel_points_custom_reward_redemption.add', twitch, id, new Date().toISOString()));
  }
  const activity = async () => (await (await fetch(base + '/activity', { headers })).json()).rows;
  const rows = await activity();
  assert.equal(rows.length, 1);
  assert.equal(rows[0].viewer, 'Luna');
  assert.match(rows[0].outcome, /^Alert (started|queued)$/);
  assert.equal((await post('/test', { rewardId: 'reward-1', action: 'tempest.dice.roll' })).status, 200);
  const preview = (await activity())[0];
  assert.equal(preview.viewer, 'Studio test');
  assert.match(preview.outcome, /dice|Browser Source/i);
  assert.equal((await post('/resolve', { channelId: 'other', id: 'redemption-1', status: 'CANCELED' })).status, 400);
});
