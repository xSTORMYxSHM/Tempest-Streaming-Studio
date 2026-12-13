import { readFile } from 'node:fs/promises';
import path from 'node:path';

const actionIdPattern = /^[a-z0-9]+(?:[._-][a-z0-9]+)+$/;
const requestIdPattern = /^[a-z0-9][a-z0-9-]{7,79}$/i;
const diceId = 'tempest.dice.roll';
const themeFields = [
  'preset', 'brandName', 'eyebrow', 'title', 'accent', 'background', 'surface', 'text', 'muted',
  'font', 'cardLayout', 'density', 'cornerRadius', 'showLogo', 'showStatus', 'showPattern', 'uppercaseLabels'
];

class PreviewError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export function createStudioPreview(port) {
  const defaultTokenPath = process.env.APPDATA
    ? path.join(process.env.APPDATA, '@tempest', 'studio-desktop', 'bridge', 'bridge-token')
    : '';
  const tokenPath = process.env.TEMPEST_BRIDGE_TOKEN_FILE || defaultTokenPath;
  const designPath = path.resolve(path.dirname(tokenPath), '..', 'twitch-panel-design.json');
  const bridgePort = Number(process.env.TEMPEST_BRIDGE_PORT || 4765);
  if (!Number.isInteger(bridgePort) || bridgePort < 1 || bridgePort > 65535 || bridgePort === port) {
    throw new Error('TEMPEST_BRIDGE_PORT must be a valid local port distinct from the preview port.');
  }
  const bridgeOrigin = `http://127.0.0.1:${bridgePort}`;

  async function getToken() {
    const token = await readFile(tokenPath, 'utf8').catch(() => '');
    if (!/^[a-f0-9]{64}$/i.test(token.trim())) {
      throw new PreviewError(503, 'Open Studio or set TEMPEST_BRIDGE_TOKEN_FILE to the running Studio’s Bridge token file.');
    }
    return token.trim();
  }

  async function bridgeRequest(route, token, body) {
    const response = await fetch(bridgeOrigin + route, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'X-Tempest-Token': token, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(body === undefined ? 2500 : 5000)
    }).catch(() => { throw new PreviewError(503, 'Studio is unavailable. Open it and try again.'); });
    if (response.status === 401 || (body === undefined && !response.ok)) {
      await response.body?.cancel();
      throw new PreviewError(503, 'Could not connect to Studio’s Bridge. Check the running build and token file.');
    }
    return { status: response.status, data: await response.json() };
  }

  async function studioState(token) {
    const [catalog, placements, safety, dice, twitch] = await Promise.all([
      '/v1/sound-alerts', '/v1/extension-features', '/v1/safety', '/v1/dice-overlay', '/v1/integrations/twitch'
    ].map((route) => bridgeRequest(route, token).then(({ data }) => data)));
    const mainframeIds = new Set(placements.features
      .filter((feature) => feature.destinations.includes('mainframe') || feature.destinations.includes('streaming'))
      .map((feature) => feature.id));
    const items = catalog.alerts.filter((alert) => alert.enabled && mainframeIds.has(alert.id)).map((alert) => ({
      id: alert.id,
      name: alert.name,
      category: alert.interactionCategory || 'other',
      placementMode: alert.placementMode === 'viewer' ? 'viewer' : 'fixed',
      accent: /^#[a-f0-9]{6}$/i.test(alert.accent) ? alert.accent : '#54F2EB',
      glyph: alert.name.split(/\s+/).filter(Boolean).slice(0, 2).map((part) => part[0]).join('').toUpperCase() || 'FX'
    }));
    if (dice.settings?.enabled && mainframeIds.has(diceId)) {
      items.push({ id: diceId, name: 'Roll a d20', category: 'community', placementMode: 'fixed', accent: '#8BEAFF', glyph: 'D20' });
    }
    return {
      items,
      armed: safety.armed === true,
      channelId: twitch.oauth?.account?.userId || 'studio-preview'
    };
  }

  async function panelDesign() {
    try {
      const saved = JSON.parse(await readFile(designPath, 'utf8'));
      return Object.fromEntries(themeFields.filter((key) => ['string', 'number', 'boolean'].includes(typeof saved[key]))
        .map((key) => [key, saved[key]]));
    } catch {
      return undefined;
    }
  }

  async function trigger(request, url, actionId) {
    if (request.headers.origin !== url.origin || request.headers['content-type'] !== 'application/json') {
      throw new PreviewError(403, 'Actions can only be sent from the local Studio preview.');
    }
    if (!actionIdPattern.test(actionId)) throw new PreviewError(400, 'Invalid action.');
    let raw = '';
    for await (const chunk of request) {
      raw += chunk.toString();
      if (raw.length > 2048) throw new PreviewError(413, 'Action request is too large.');
    }
    let payload;
    try { payload = JSON.parse(raw); }
    catch { throw new PreviewError(400, 'Invalid action request.'); }
    if (typeof payload?.requestId !== 'string' || !requestIdPattern.test(payload.requestId)) {
      throw new PreviewError(400, 'Invalid request ID.');
    }

    const token = await getToken();
    const state = await studioState(token);
    if (!state.armed) throw new PreviewError(409, 'Viewer interactions are paused in Studio.');
    const item = state.items.find((action) => action.id === actionId);
    if (!item) throw new PreviewError(404, 'This action is disabled or no longer assigned to Streaming Overlay.');
    const placement = payload.placement;
    if (item.placementMode === 'viewer' &&
      !(Number.isFinite(placement?.x) && placement.x >= 0 && placement.x <= 1 &&
        Number.isFinite(placement?.y) && placement.y >= 0 && placement.y <= 1)) {
      throw new PreviewError(400, 'Choose a valid point on the preview before activating this action.');
    }
    const result = await bridgeRequest('/v1/integrations/twitch/events', token, {
      schemaVersion: 1,
      id: `studio-preview:${payload.requestId}`,
      source: 'twitch',
      topic: 'viewer.interaction.requested',
      occurredAt: new Date().toISOString(),
      channel: { id: state.channelId },
      viewer: { id: 'studio-preview-viewer', displayName: 'Studio Test Viewer' },
      payload: { action: actionId, ...(item.placementMode === 'viewer' ? { placement: { x: placement.x, y: placement.y } } : {}) }
    });
    if (result.data.accepted !== true) {
      const status = result.status >= 400 ? result.status : 409;
      throw new PreviewError(status, result.data.duplicate ? 'Studio already received this action.' :
        status >= 500 ? 'Studio could not run this action. Check Studio Diagnostics.' : result.data.error || 'Studio rejected this action.');
    }
    return { accepted: true };
  }

  return async (request, response, url) => {
    if (!url.pathname.startsWith('/studio-preview/')) return false;
    const send = (status, body) => {
      response.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Cross-Origin-Resource-Policy': 'same-origin'
      });
      response.end(JSON.stringify(body));
    };
    try {
      if (request.method === 'GET' && url.pathname === '/studio-preview/catalog') {
        const [state, design] = await Promise.all([getToken().then(studioState), panelDesign()]);
        send(200, { items: state.items, studioConnected: true, armed: state.armed, panelDesign: design });
      } else {
        const match = /^\/studio-preview\/interactions\/([^/]+)\/trigger$/.exec(url.pathname);
        if (request.method !== 'POST' || !match) throw new PreviewError(404, 'Unknown Studio preview route.');
        send(202, await trigger(request, url, match[1]));
      }
    } catch (error) {
      send(error instanceof PreviewError ? error.status : 502, {
        error: error instanceof PreviewError ? error.message : 'Studio returned an invalid preview response.'
      });
    }
    return true;
  };
}
