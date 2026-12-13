import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizedTwitchEventTopics, TempestAlertScenePlacement, TempestNormalizedTwitchEvent, TempestTwitchAlertDesign, TempestTwitchAlertVariant, TempestTwitchAlertVariantCondition, TempestTwitchVisualAlertDefinition } from '@tempest/contracts';

interface TwitchVisualAlertDocument {
  schemaVersion: 1;
  alerts: TempestTwitchVisualAlertDefinition[];
  updatedAt: string;
}

export function defaultTwitchAlertDesign(): TempestTwitchAlertDesign {
  return {
    preset: 'tempest', layout: 'media-left', position: 'bottom-center', positionOffsetX: 0, positionOffsetY: 0, customPositionX: 50, customPositionY: 82, scale: 1, entranceAnimation: 'slide-up', exitAnimation: 'fade', textAnimation: 'glow',
    headlineTemplate: '{event}', detailTemplate: 'Triggered by {viewer}', showEyebrow: true, showHeadline: true, showDetail: true, showViewerMessage: true,
    fontFamily: 'Inter', fontSize: 42, eyebrowFontSize: 13, detailFontSize: 21, messageFontSize: 16, fontWeight: 800, textAlign: 'left', textColor: '#F5FBFF', secondaryTextColor: '#A9BDC7', eyebrowTextColor: '#54F2EB', messageTextColor: '#F5FBFF', textShadow: 0.35, letterSpacing: 0,
    textOffsetX: 0, textOffsetY: 0, textPositionX: 50, textPositionY: 72, eyebrowPositionX: 50, eyebrowPositionY: 52, headlinePositionX: 50, headlinePositionY: 63, detailPositionX: 50, detailPositionY: 74, messagePositionX: 50, messagePositionY: 84, eyebrowMaxWidth: 1000, headlineMaxWidth: 1800, detailMaxWidth: 1600, messageMaxWidth: 1600, cardWidth: 900, backgroundColor: '#050C13', backgroundOpacity: 0.94, borderWidth: 1, borderRadius: 24, padding: 22, cardShadow: 0.55,
    mediaWidth: 320, mediaHeight: 210, mediaFit: 'contain', mediaScale: 1, mediaPositionX: 50, mediaPositionY: 50, mediaOpacity: 1, mediaBorderRadius: 16, mediaDelayMs: 0, textDelayMs: 0, textDurationMs: 0, soundDelayMs: 0,
    ttsEnabled: false, ttsTemplate: '{viewer}: {event}', ttsVolume: 0.8, ttsRate: 1, ttsPitch: 1, customHtml: '', customCss: '', customJavaScript: ''
  };
}

const seeds: TempestTwitchVisualAlertDefinition[] = [
  { schemaVersion: 1, id: 'twitch.follow', topic: 'viewer.followed', name: 'New Follower', enabled: true, durationMs: 6000, volume: 0.8, accent: '#54F2EB', design: defaultTwitchAlertDesign() },
  { schemaVersion: 1, id: 'twitch.subscription', topic: 'viewer.subscription.started', variant: 'standard', name: 'New Subscription', enabled: true, durationMs: 7000, volume: 0.8, accent: '#A98BFF', design: defaultTwitchAlertDesign() },
  { schemaVersion: 1, id: 'twitch.gift-subscription', topic: 'viewer.subscription.started', variant: 'gift', name: 'Gift Subscription', enabled: true, durationMs: 7000, volume: 0.8, accent: '#F5A6D5', design: defaultTwitchAlertDesign() },
  { schemaVersion: 1, id: 'twitch.cheer', topic: 'viewer.cheer.received', name: 'Cheer / Bits', enabled: true, durationMs: 7000, volume: 0.8, accent: '#8D74E8', design: defaultTwitchAlertDesign() },
  { schemaVersion: 1, id: 'twitch.raid', topic: 'viewer.raid.received', name: 'Incoming Raid', enabled: true, durationMs: 9000, volume: 0.8, accent: '#FF955C', design: defaultTwitchAlertDesign() },
  { schemaVersion: 1, id: 'twitch.channel-points', topic: 'viewer.reward.redeemed', name: 'Channel Point Reward', enabled: true, durationMs: 6000, volume: 0.8, accent: '#7CF0B2', design: defaultTwitchAlertDesign() }
];
const seedIds = new Set(seeds.map((alert) => alert.id));
const idPattern = /^[a-z0-9]+(?:[._-][a-z0-9]+)+$/;

const copy = <T>(value: T): T => structuredClone(value);

function choice<T extends string>(value: unknown, fallback: T, choices: readonly T[], field: string): T {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !choices.includes(value as T)) throw new Error(`${field} must be one of: ${choices.join(', ')}.`);
  return value as T;
}

function numberRange(value: unknown, fallback: number, minimum: number, maximum: number, field: string, integer = false): number {
  if (value === undefined) return fallback;
  const number = Number(value);
  if (!Number.isFinite(number) || number < minimum || number > maximum || (integer && !Number.isInteger(number))) throw new Error(`${field} must be between ${minimum} and ${maximum}.`);
  return number;
}

function designColor(value: unknown, fallback: string, field: string): string {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !/^#[0-9a-f]{6}$/i.test(value)) throw new Error(`${field} must be a six-digit hex color.`);
  return value.toUpperCase();
}

function designText(value: unknown, fallback: string, maximum: number, field: string): string {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || value.length > maximum || /\0/.test(value)) throw new Error(`${field} must contain at most ${maximum} characters.`);
  return value;
}

const alertPositions = ['top-left', 'top-center', 'top-right', 'center-left', 'center', 'center-right', 'bottom-left', 'bottom-center', 'bottom-right', 'custom'] as const;

function validateScenePlacements(value: unknown): TempestAlertScenePlacement[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 100) throw new Error('design.scenePlacements must contain at most 100 scene placements.');
  const sceneNames = new Set<string>();
  return value.map((entry, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error(`design.scenePlacements[${index}] must be an object.`);
    const input = entry as Record<string, unknown>;
    const allowed = new Set(['sceneName', 'position', 'positionOffsetX', 'positionOffsetY', 'customPositionX', 'customPositionY', 'scale']);
    for (const key of Object.keys(input)) if (!allowed.has(key)) throw new Error(`design.scenePlacements[${index}].${key} is not supported.`);
    const sceneName = typeof input.sceneName === 'string' ? input.sceneName.trim() : '';
    if (!sceneName || sceneName.length > 120 || /[\0\r\n]/.test(sceneName)) throw new Error(`design.scenePlacements[${index}].sceneName must contain 1 to 120 characters.`);
    const normalizedName = sceneName.toLocaleLowerCase();
    if (sceneNames.has(normalizedName)) throw new Error(`design.scenePlacements contains more than one placement for ${sceneName}.`);
    sceneNames.add(normalizedName);
    return {
      sceneName,
      position: choice(input.position, 'custom', alertPositions, `design.scenePlacements[${index}].position`),
      positionOffsetX: numberRange(input.positionOffsetX, 0, -1000, 1000, `design.scenePlacements[${index}].positionOffsetX`, true),
      positionOffsetY: numberRange(input.positionOffsetY, 0, -1000, 1000, `design.scenePlacements[${index}].positionOffsetY`, true),
      customPositionX: numberRange(input.customPositionX, 50, 0, 100, `design.scenePlacements[${index}].customPositionX`),
      customPositionY: numberRange(input.customPositionY, 82, 0, 100, `design.scenePlacements[${index}].customPositionY`),
      scale: numberRange(input.scale, 1, 0.25, 2, `design.scenePlacements[${index}].scale`)
    };
  });
}

export function resolveTwitchAlertDesignForScene(design: TempestTwitchAlertDesign, sceneName?: string): TempestTwitchAlertDesign {
  const normalizedName = sceneName?.trim().toLocaleLowerCase();
  if (!normalizedName) return structuredClone(design);
  const placement = design.scenePlacements?.find((entry) => entry.sceneName.toLocaleLowerCase() === normalizedName);
  if (!placement) return structuredClone(design);
  const { sceneName: _sceneName, ...override } = placement;
  return { ...structuredClone(design), ...override };
}

export function validateTwitchAlertDesign(value: unknown): TempestTwitchAlertDesign {
  if (value !== undefined && (!value || typeof value !== 'object' || Array.isArray(value))) throw new Error('design must be an object.');
  const input = (value || {}) as Record<string, unknown>;
  const base = defaultTwitchAlertDesign();
  const scenePlacements = validateScenePlacements(input.scenePlacements);
  return {
    preset: choice(input.preset, base.preset, ['tempest', 'minimal', 'compact', 'glass', 'neon', 'cinematic'], 'design.preset'),
    layout: choice(input.layout, base.layout, ['media-left', 'media-right', 'media-top', 'media-overlay', 'text-only', 'media-only'], 'design.layout'),
    position: choice(input.position, base.position, alertPositions, 'design.position'),
    positionOffsetX: numberRange(input.positionOffsetX, base.positionOffsetX, -1000, 1000, 'design.positionOffsetX', true),
    positionOffsetY: numberRange(input.positionOffsetY, base.positionOffsetY, -1000, 1000, 'design.positionOffsetY', true),
    customPositionX: numberRange(input.customPositionX, base.customPositionX, 0, 100, 'design.customPositionX'),
    customPositionY: numberRange(input.customPositionY, base.customPositionY, 0, 100, 'design.customPositionY'),
    scale: numberRange(input.scale, base.scale, 0.25, 2, 'design.scale'),
    ...(scenePlacements.length ? { scenePlacements } : {}),
    entranceAnimation: choice(input.entranceAnimation, base.entranceAnimation, ['fade', 'slide-up', 'slide-down', 'slide-left', 'slide-right', 'zoom', 'bounce', 'flip', 'glitch'], 'design.entranceAnimation'),
    exitAnimation: choice(input.exitAnimation, base.exitAnimation, ['fade', 'slide-up', 'slide-down', 'slide-left', 'slide-right', 'zoom'], 'design.exitAnimation'),
    textAnimation: choice(input.textAnimation, base.textAnimation, ['none', 'pulse', 'wiggle', 'glow', 'typewriter'], 'design.textAnimation'),
    headlineTemplate: designText(input.headlineTemplate, base.headlineTemplate, 240, 'design.headlineTemplate'),
    detailTemplate: designText(input.detailTemplate, base.detailTemplate, 320, 'design.detailTemplate'),
    showEyebrow: input.showEyebrow === undefined ? base.showEyebrow : Boolean(input.showEyebrow),
    showHeadline: input.showHeadline === undefined ? base.showHeadline : Boolean(input.showHeadline),
    showDetail: input.showDetail === undefined ? base.showDetail : Boolean(input.showDetail),
    showViewerMessage: input.showViewerMessage === undefined ? base.showViewerMessage : Boolean(input.showViewerMessage),
    fontFamily: choice(input.fontFamily, base.fontFamily, ['Inter', 'Segoe UI', 'Consolas', 'Arial', 'Georgia', 'Impact', 'Trebuchet MS', 'Times New Roman'], 'design.fontFamily'),
    fontSize: numberRange(input.fontSize, base.fontSize, 16, 120, 'design.fontSize', true),
    eyebrowFontSize: numberRange(input.eyebrowFontSize, base.eyebrowFontSize, 8, 72, 'design.eyebrowFontSize', true),
    detailFontSize: numberRange(input.detailFontSize, base.detailFontSize, 10, 100, 'design.detailFontSize', true),
    messageFontSize: numberRange(input.messageFontSize, base.messageFontSize, 10, 100, 'design.messageFontSize', true),
    fontWeight: numberRange(input.fontWeight, base.fontWeight, 100, 900, 'design.fontWeight', true),
    textAlign: choice(input.textAlign, base.textAlign, ['left', 'center', 'right'], 'design.textAlign'),
    textColor: designColor(input.textColor, base.textColor, 'design.textColor'),
    secondaryTextColor: designColor(input.secondaryTextColor, base.secondaryTextColor, 'design.secondaryTextColor'),
    eyebrowTextColor: designColor(input.eyebrowTextColor, base.eyebrowTextColor, 'design.eyebrowTextColor'),
    messageTextColor: designColor(input.messageTextColor, base.messageTextColor, 'design.messageTextColor'),
    textShadow: numberRange(input.textShadow, base.textShadow, 0, 1, 'design.textShadow'),
    letterSpacing: numberRange(input.letterSpacing, base.letterSpacing, -5, 30, 'design.letterSpacing'),
    textOffsetX: numberRange(input.textOffsetX, base.textOffsetX, -1500, 1500, 'design.textOffsetX', true),
    textOffsetY: numberRange(input.textOffsetY, base.textOffsetY, -1000, 1000, 'design.textOffsetY', true),
    textPositionX: numberRange(input.textPositionX, base.textPositionX, 0, 100, 'design.textPositionX'),
    textPositionY: numberRange(input.textPositionY, base.textPositionY, 0, 100, 'design.textPositionY'),
    eyebrowPositionX: numberRange(input.eyebrowPositionX, input.textPositionX === undefined ? base.eyebrowPositionX : Number(input.textPositionX), 0, 100, 'design.eyebrowPositionX'),
    eyebrowPositionY: numberRange(input.eyebrowPositionY, input.textPositionY === undefined ? base.eyebrowPositionY : Math.max(0, Number(input.textPositionY) - 11), 0, 100, 'design.eyebrowPositionY'),
    headlinePositionX: numberRange(input.headlinePositionX, input.textPositionX === undefined ? base.headlinePositionX : Number(input.textPositionX), 0, 100, 'design.headlinePositionX'),
    headlinePositionY: numberRange(input.headlinePositionY, input.textPositionY === undefined ? base.headlinePositionY : Number(input.textPositionY), 0, 100, 'design.headlinePositionY'),
    detailPositionX: numberRange(input.detailPositionX, input.textPositionX === undefined ? base.detailPositionX : Number(input.textPositionX), 0, 100, 'design.detailPositionX'),
    detailPositionY: numberRange(input.detailPositionY, input.textPositionY === undefined ? base.detailPositionY : Math.min(100, Number(input.textPositionY) + 11), 0, 100, 'design.detailPositionY'),
    messagePositionX: numberRange(input.messagePositionX, input.textPositionX === undefined ? base.messagePositionX : Number(input.textPositionX), 0, 100, 'design.messagePositionX'),
    messagePositionY: numberRange(input.messagePositionY, input.textPositionY === undefined ? base.messagePositionY : Math.min(100, Number(input.textPositionY) + 21), 0, 100, 'design.messagePositionY'),
    eyebrowMaxWidth: numberRange(input.eyebrowMaxWidth, base.eyebrowMaxWidth, 100, 2400, 'design.eyebrowMaxWidth', true),
    headlineMaxWidth: numberRange(input.headlineMaxWidth, base.headlineMaxWidth, 100, 2400, 'design.headlineMaxWidth', true),
    detailMaxWidth: numberRange(input.detailMaxWidth, base.detailMaxWidth, 100, 2400, 'design.detailMaxWidth', true),
    messageMaxWidth: numberRange(input.messageMaxWidth, base.messageMaxWidth, 100, 2400, 'design.messageMaxWidth', true),
    cardWidth: numberRange(input.cardWidth, base.cardWidth, 280, 2600, 'design.cardWidth', true),
    backgroundColor: designColor(input.backgroundColor, base.backgroundColor, 'design.backgroundColor'),
    backgroundOpacity: numberRange(input.backgroundOpacity, base.backgroundOpacity, 0, 1, 'design.backgroundOpacity'),
    borderWidth: numberRange(input.borderWidth, base.borderWidth, 0, 16, 'design.borderWidth', true),
    borderRadius: numberRange(input.borderRadius, base.borderRadius, 0, 100, 'design.borderRadius', true),
    padding: numberRange(input.padding, base.padding, 0, 100, 'design.padding', true),
    cardShadow: numberRange(input.cardShadow, base.cardShadow, 0, 1, 'design.cardShadow'),
    mediaWidth: numberRange(input.mediaWidth, base.mediaWidth, 40, 2400, 'design.mediaWidth', true),
    mediaHeight: numberRange(input.mediaHeight, base.mediaHeight, 40, 1440, 'design.mediaHeight', true),
    mediaFit: choice(input.mediaFit, base.mediaFit, ['contain', 'cover', 'fill'], 'design.mediaFit'),
    mediaScale: numberRange(input.mediaScale, base.mediaScale, 0.25, 4, 'design.mediaScale'),
    mediaPositionX: numberRange(input.mediaPositionX, base.mediaPositionX, 0, 100, 'design.mediaPositionX'),
    mediaPositionY: numberRange(input.mediaPositionY, base.mediaPositionY, 0, 100, 'design.mediaPositionY'),
    mediaOpacity: numberRange(input.mediaOpacity, base.mediaOpacity, 0, 1, 'design.mediaOpacity'),
    mediaBorderRadius: numberRange(input.mediaBorderRadius, base.mediaBorderRadius, 0, 100, 'design.mediaBorderRadius', true),
    mediaDelayMs: numberRange(input.mediaDelayMs, base.mediaDelayMs, 0, 60000, 'design.mediaDelayMs', true),
    textDelayMs: numberRange(input.textDelayMs, base.textDelayMs, 0, 60000, 'design.textDelayMs', true),
    textDurationMs: numberRange(input.textDurationMs, base.textDurationMs, 0, 60000, 'design.textDurationMs', true),
    soundDelayMs: numberRange(input.soundDelayMs, base.soundDelayMs, 0, 60000, 'design.soundDelayMs', true),
    ttsEnabled: input.ttsEnabled === undefined ? base.ttsEnabled : Boolean(input.ttsEnabled),
    ttsTemplate: designText(input.ttsTemplate, base.ttsTemplate, 320, 'design.ttsTemplate'),
    ttsVolume: numberRange(input.ttsVolume, base.ttsVolume, 0, 1, 'design.ttsVolume'),
    ttsRate: numberRange(input.ttsRate, base.ttsRate, 0.5, 2, 'design.ttsRate'),
    ttsPitch: numberRange(input.ttsPitch, base.ttsPitch, 0.5, 2, 'design.ttsPitch'),
    customHtml: designText(input.customHtml, base.customHtml, 24000, 'design.customHtml'),
    customCss: designText(input.customCss, base.customCss, 24000, 'design.customCss'),
    customJavaScript: designText(input.customJavaScript, base.customJavaScript, 24000, 'design.customJavaScript')
  };
}

function validateVisualUri(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string') throw new Error('visualUri must be a local image or video file URI.');
  const url = new URL(value);
  if (url.protocol !== 'file:') throw new Error('Twitch Alert visuals must remain local file URIs.');
  const extension = path.extname(fileURLToPath(url)).toLowerCase();
  if (!['.png', '.jpg', '.jpeg', '.gif', '.webp', '.avif', '.mp4', '.webm'].includes(extension)) throw new Error('Twitch Alert visuals support PNG, JPG, GIF, WebP, AVIF, MP4, or WebM files.');
  return url.href;
}

function validateAudioUri(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string') throw new Error('audioUri must be a local audio file URI.');
  const url = new URL(value);
  if (url.protocol !== 'file:') throw new Error('Twitch Alert audio must remain a local file URI.');
  const extension = path.extname(fileURLToPath(url)).toLowerCase();
  if (!['.mp3', '.wav', '.ogg', '.m4a', '.aac', '.flac'].includes(extension)) throw new Error('Twitch Alert audio supports MP3, WAV, OGG, M4A, AAC, or FLAC files.');
  return url.href;
}

function optionalWholeNumber(value: unknown, field: string): number | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const number = Number(value);
  if (!Number.isInteger(number) || number < 0 || number > 1000000000) throw new Error(`${field} must be a whole number between 0 and 1000000000.`);
  return number;
}

function validateVariantCondition(value: unknown): TempestTwitchAlertVariantCondition {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Variant condition must be an object.');
  const input = value as Record<string, unknown>;
  const allowed = new Set(['minimumBits', 'maximumBits', 'minimumViewers', 'maximumViewers', 'minimumMonths', 'maximumMonths', 'subscriptionTier', 'rewardId', 'minimumRewardCost', 'maximumRewardCost']);
  for (const key of Object.keys(input)) if (!allowed.has(key)) throw new Error(`${key} is not a supported variant condition.`);
  const condition: TempestTwitchAlertVariantCondition = {
    ...(optionalWholeNumber(input.minimumBits, 'condition.minimumBits') === undefined ? {} : { minimumBits: optionalWholeNumber(input.minimumBits, 'condition.minimumBits') }),
    ...(optionalWholeNumber(input.maximumBits, 'condition.maximumBits') === undefined ? {} : { maximumBits: optionalWholeNumber(input.maximumBits, 'condition.maximumBits') }),
    ...(optionalWholeNumber(input.minimumViewers, 'condition.minimumViewers') === undefined ? {} : { minimumViewers: optionalWholeNumber(input.minimumViewers, 'condition.minimumViewers') }),
    ...(optionalWholeNumber(input.maximumViewers, 'condition.maximumViewers') === undefined ? {} : { maximumViewers: optionalWholeNumber(input.maximumViewers, 'condition.maximumViewers') }),
    ...(optionalWholeNumber(input.minimumMonths, 'condition.minimumMonths') === undefined ? {} : { minimumMonths: optionalWholeNumber(input.minimumMonths, 'condition.minimumMonths') }),
    ...(optionalWholeNumber(input.maximumMonths, 'condition.maximumMonths') === undefined ? {} : { maximumMonths: optionalWholeNumber(input.maximumMonths, 'condition.maximumMonths') }),
    ...(optionalWholeNumber(input.minimumRewardCost, 'condition.minimumRewardCost') === undefined ? {} : { minimumRewardCost: optionalWholeNumber(input.minimumRewardCost, 'condition.minimumRewardCost') }),
    ...(optionalWholeNumber(input.maximumRewardCost, 'condition.maximumRewardCost') === undefined ? {} : { maximumRewardCost: optionalWholeNumber(input.maximumRewardCost, 'condition.maximumRewardCost') })
  };
  if (input.subscriptionTier !== undefined) {
    if (typeof input.subscriptionTier !== 'string' || !['prime', '1000', '2000', '3000'].includes(input.subscriptionTier.toLowerCase())) throw new Error('condition.subscriptionTier must be Prime, Tier 1, Tier 2, or Tier 3.');
    condition.subscriptionTier = input.subscriptionTier.toLowerCase() as TempestTwitchAlertVariantCondition['subscriptionTier'];
  }
  if (input.rewardId !== undefined) {
    if (typeof input.rewardId !== 'string' || !input.rewardId.trim() || input.rewardId.length > 160) throw new Error('condition.rewardId must contain 1 to 160 characters.');
    condition.rewardId = input.rewardId.trim();
  }
  if (!Object.keys(condition).length) throw new Error('A variant needs at least one matching condition.');
  for (const [minimum, maximum] of [['minimumBits', 'maximumBits'], ['minimumViewers', 'maximumViewers'], ['minimumMonths', 'maximumMonths'], ['minimumRewardCost', 'maximumRewardCost']] as const) {
    if (condition[minimum] !== undefined && condition[maximum] !== undefined && condition[minimum]! > condition[maximum]!) throw new Error(`${minimum} cannot be greater than ${maximum}.`);
  }
  return condition;
}

function validateAlertVariant(value: unknown, index: number): TempestTwitchAlertVariant {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`alertVariants[${index}] must be an object.`);
  const input = value as Record<string, unknown>;
  const id = typeof input.id === 'string' ? input.id.trim().toLowerCase() : '';
  if (!/^[a-z0-9]+(?:[._-][a-z0-9]+)*$/.test(id)) throw new Error(`alertVariants[${index}].id must use letters, numbers, dots, dashes, or underscores.`);
  if (typeof input.name !== 'string' || !input.name.trim() || input.name.length > 80) throw new Error(`alertVariants[${index}].name is required and may contain at most 80 characters.`);
  const durationMs = numberRange(input.durationMs, 6000, 1000, 60000, `alertVariants[${index}].durationMs`, true);
  const volume = numberRange(input.volume, 0.8, 0, 1, `alertVariants[${index}].volume`);
  const accent = designColor(input.accent, '#54F2EB', `alertVariants[${index}].accent`);
  return {
    schemaVersion: 1,
    id,
    name: input.name.trim(),
    enabled: input.enabled === undefined ? true : Boolean(input.enabled),
    priority: numberRange(input.priority, 0, -1000, 1000, `alertVariants[${index}].priority`, true),
    condition: validateVariantCondition(input.condition),
    durationMs,
    audioUri: validateAudioUri(input.audioUri),
    volume,
    visualUri: validateVisualUri(input.visualUri),
    accent,
    design: validateTwitchAlertDesign(input.design)
  };
}

function validateAlertVariants(value: unknown): TempestTwitchAlertVariant[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 40) throw new Error('alertVariants must be an array containing at most 40 variants.');
  const variants = value.map(validateAlertVariant);
  if (new Set(variants.map((variant) => variant.id)).size !== variants.length) throw new Error('Variant identifiers must be unique within an alert.');
  return variants;
}

function conditionMatches(condition: TempestTwitchAlertVariantCondition, event: TempestNormalizedTwitchEvent): boolean {
  const bits = Number(event.payload.bits);
  const viewers = Number(event.payload.viewers);
  const months = Number(event.payload.cumulativeMonths);
  const rewardCost = Number(event.payload.rewardCost);
  if (condition.minimumBits !== undefined && (!Number.isFinite(bits) || bits < condition.minimumBits)) return false;
  if (condition.maximumBits !== undefined && (!Number.isFinite(bits) || bits > condition.maximumBits)) return false;
  if (condition.minimumViewers !== undefined && (!Number.isFinite(viewers) || viewers < condition.minimumViewers)) return false;
  if (condition.maximumViewers !== undefined && (!Number.isFinite(viewers) || viewers > condition.maximumViewers)) return false;
  if (condition.minimumMonths !== undefined && (!Number.isFinite(months) || months < condition.minimumMonths)) return false;
  if (condition.maximumMonths !== undefined && (!Number.isFinite(months) || months > condition.maximumMonths)) return false;
  if (condition.minimumRewardCost !== undefined && (!Number.isFinite(rewardCost) || rewardCost < condition.minimumRewardCost)) return false;
  if (condition.maximumRewardCost !== undefined && (!Number.isFinite(rewardCost) || rewardCost > condition.maximumRewardCost)) return false;
  if (condition.subscriptionTier !== undefined && String(event.payload.tier || '').toLowerCase() !== condition.subscriptionTier) return false;
  if (condition.rewardId !== undefined && String(event.payload.rewardId || '') !== condition.rewardId) return false;
  return true;
}

function applyVariant(alert: TempestTwitchVisualAlertDefinition, variant: TempestTwitchAlertVariant): TempestTwitchVisualAlertDefinition {
  return {
    ...alert,
    name: variant.name,
    durationMs: variant.durationMs,
    audioUri: variant.audioUri,
    volume: variant.volume,
    visualUri: variant.visualUri,
    accent: variant.accent,
    design: variant.design,
    selectedVariantId: variant.id,
    selectedVariantName: variant.name
  };
}

export function validateStormframeName(value: unknown): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || value.length > 128 || /[\x00-\x1F\x7F]/.test(value)) {
    throw new Error('Stormframe selection must be a name of at most 128 printable characters.');
  }
  return value.trim();
}

function validateTempest2DAction(value: unknown): string {
  const action = value === undefined || value === null ? '' : String(value).trim();
  if (action.length > 128 || /[\r\n\0]/.test(action)) throw new Error('Tempest 2D action must contain at most 128 printable characters.');
  return action;
}

function validate(input: TempestTwitchVisualAlertDefinition): TempestTwitchVisualAlertDefinition {
  if (input.schemaVersion !== 1) throw new Error('Twitch Alert schemaVersion must be 1.');
  if (typeof input.id !== 'string' || !idPattern.test(input.id)) throw new Error('Twitch Alert id must be a namespaced identifier.');
  if (typeof input.name !== 'string' || !input.name.trim()) throw new Error('Twitch Alert name is required.');
  if (!normalizedTwitchEventTopics.includes(input.topic)) throw new Error('Twitch Alert topic is not a supported normalized Twitch event.');
  if (input.variant !== undefined && (input.topic !== 'viewer.subscription.started' || !['standard', 'gift'].includes(input.variant))) throw new Error('variant is only supported for standard or gift subscription alerts.');
  const durationMs = Number(input.durationMs);
  if (!Number.isInteger(durationMs) || durationMs < 1000 || durationMs > 60000) throw new Error('durationMs must be an integer between 1000 and 60000.');
  const volume = Number(input.volume);
  if (!Number.isFinite(volume) || volume < 0 || volume > 1) throw new Error('volume must be between 0 and 1.');
  if (typeof input.enabled !== 'boolean') throw new Error('enabled must be boolean.');
  const tempest2dEnabled = input.tempest2dEnabled === undefined ? false : input.tempest2dEnabled;
  if (typeof tempest2dEnabled !== 'boolean') throw new Error('tempest2dEnabled must be boolean.');
  const tempest2dAction = validateTempest2DAction(input.tempest2dAction);
  const stormframeAudioLinkEnabled = input.stormframeAudioLinkEnabled === undefined ? false : input.stormframeAudioLinkEnabled;
  if (typeof stormframeAudioLinkEnabled !== 'boolean') throw new Error('stormframeAudioLinkEnabled must be boolean.');
  if (!/^#[0-9a-f]{6}$/i.test(input.accent)) throw new Error('accent must be a six-digit hex color.');
  return { ...input, name: input.name.trim(), tempest2dEnabled, tempest2dAction, stormframeDance: validateStormframeName(input.stormframeDance), stormframeExpression: validateStormframeName(input.stormframeExpression), stormframeAudioLinkEnabled, durationMs, audioUri: validateAudioUri(input.audioUri), volume, visualUri: validateVisualUri(input.visualUri), accent: input.accent.toUpperCase(), design: validateTwitchAlertDesign(input.design), alertVariants: validateAlertVariants(input.alertVariants) };
}

function eventSignature(alert: Pick<TempestTwitchVisualAlertDefinition, 'topic' | 'variant'>): string {
  return `${alert.topic}:${alert.topic === 'viewer.subscription.started' ? alert.variant || 'standard' : ''}`;
}

export class TempestTwitchVisualAlertCatalog {
  private alerts: TempestTwitchVisualAlertDefinition[] = [];
  private readonly documentPath: string;

  constructor(private readonly dataDirectory: string) {
    this.documentPath = path.join(dataDirectory, 'twitch-visual-alerts.json');
  }

  async initialize(): Promise<void> {
    let stored: TwitchVisualAlertDocument | undefined;
    try { stored = JSON.parse(await readFile(this.documentPath, 'utf8')) as TwitchVisualAlertDocument; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
    const storedById = new Map((stored?.alerts || []).map((alert) => [alert.id, alert]));
    this.alerts = seeds.map((seed) => {
      try { return validate({ ...seed, ...storedById.get(seed.id), id: seed.id, topic: seed.topic, variant: seed.variant, custom: false }); }
      catch { return copy(seed); }
    });
    for (const saved of stored?.alerts || []) {
      if (seedIds.has(saved.id)) continue;
      try {
        const alert = validate({ ...saved, custom: true });
        if (!this.alerts.some((entry) => eventSignature(entry) === eventSignature(alert))) this.alerts.push(alert);
      } catch { /* Ignore invalid custom entries while preserving the bundled presets. */ }
    }
    await this.persist();
  }

  list(): TempestTwitchVisualAlertDefinition[] { return this.alerts.map(copy); }

  find(id: string): TempestTwitchVisualAlertDefinition | undefined {
    const alert = this.alerts.find((entry) => entry.id === id);
    return alert ? copy(alert) : undefined;
  }

  findForEvent(event: TempestNormalizedTwitchEvent): TempestTwitchVisualAlertDefinition | undefined {
    const isGift = event.topic === 'viewer.subscription.started' && event.payload.isGift === true;
    const alert = this.alerts.find((entry) => entry.topic === event.topic && (entry.topic !== 'viewer.subscription.started' || entry.variant === (isGift ? 'gift' : 'standard')));
    if (!alert) return undefined;
    const match = (alert.alertVariants || []).map((variant, index) => ({ variant, index })).filter(({ variant }) => variant.enabled && conditionMatches(variant.condition, event)).sort((left, right) => right.variant.priority - left.variant.priority || left.index - right.index)[0]?.variant;
    return copy(match ? applyVariant(alert, match) : alert);
  }

  resolveVariant(id: string, variantId?: string): TempestTwitchVisualAlertDefinition | undefined {
    const alert = this.alerts.find((entry) => entry.id === id);
    if (!alert) return undefined;
    if (!variantId) return copy(alert);
    const variant = alert.alertVariants?.find((entry) => entry.id === variantId);
    return variant ? copy(applyVariant(alert, variant)) : undefined;
  }

  async update(id: string, patch: unknown): Promise<TempestTwitchVisualAlertDefinition> {
    const index = this.alerts.findIndex((entry) => entry.id === id);
    if (index < 0) throw new Error(`Twitch Visual Alert ${id} was not found.`);
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('Twitch Visual Alert changes must be an object.');
    const source = patch as Record<string, unknown>;
    const allowed = new Set(['enabled', 'tempest2dEnabled', 'tempest2dAction', 'stormframeDance', 'stormframeExpression', 'stormframeAudioLinkEnabled', 'durationMs', 'audioUri', 'volume', 'visualUri', 'accent', 'design', 'alertVariants']);
    for (const key of Object.keys(source)) if (!allowed.has(key)) throw new Error(`${key} cannot be changed through the Twitch Visual Alert catalog.`);
    const updated = validate({
      ...this.alerts[index],
      ...(source.enabled === undefined ? {} : { enabled: source.enabled as boolean }),
      ...(source.tempest2dEnabled === undefined ? {} : { tempest2dEnabled: source.tempest2dEnabled as boolean }),
      ...(source.tempest2dAction === undefined ? {} : { tempest2dAction: validateTempest2DAction(source.tempest2dAction) }),
      ...(source.stormframeDance === undefined ? {} : { stormframeDance: validateStormframeName(source.stormframeDance) }),
      ...(source.stormframeExpression === undefined ? {} : { stormframeExpression: validateStormframeName(source.stormframeExpression) }),
      ...(source.stormframeAudioLinkEnabled === undefined ? {} : { stormframeAudioLinkEnabled: source.stormframeAudioLinkEnabled as boolean }),
      ...(source.durationMs === undefined ? {} : { durationMs: Number(source.durationMs) }),
      ...(Object.hasOwn(source, 'audioUri') ? { audioUri: validateAudioUri(source.audioUri) } : {}),
      ...(source.volume === undefined ? {} : { volume: Number(source.volume) }),
      ...(Object.hasOwn(source, 'visualUri') ? { visualUri: validateVisualUri(source.visualUri) } : {}),
      ...(source.accent === undefined ? {} : { accent: String(source.accent) }),
      ...(source.design === undefined ? {} : { design: validateTwitchAlertDesign(source.design) }),
      ...(source.alertVariants === undefined ? {} : { alertVariants: validateAlertVariants(source.alertVariants) }),
      updatedAt: new Date().toISOString()
    });
    this.alerts[index] = updated;
    await this.persist();
    return copy(updated);
  }

  async create(input: unknown): Promise<TempestTwitchVisualAlertDefinition> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('New Twitch Alert details must be an object.');
    const source = input as Record<string, unknown>;
    const id = typeof source.id === 'string' ? source.id.trim().toLowerCase() : '';
    const topic = source.topic as TempestTwitchVisualAlertDefinition['topic'];
    const variant = topic === 'viewer.subscription.started' ? (source.variant === 'gift' ? 'gift' : 'standard') : undefined;
    if (this.alerts.some((entry) => entry.id === id)) throw new Error(`Twitch Alert ${id} already exists.`);
    if (this.alerts.some((entry) => eventSignature(entry) === eventSignature({ topic, variant }))) throw new Error('That Twitch event already has an alert. Edit the existing preset instead.');
    const alert = validate({
      schemaVersion: 1,
      id,
      topic,
      ...(variant ? { variant } : {}),
      name: source.name as string,
      enabled: source.enabled === undefined ? true : Boolean(source.enabled),
      tempest2dEnabled: source.tempest2dEnabled === undefined ? false : source.tempest2dEnabled as boolean,
      tempest2dAction: validateTempest2DAction(source.tempest2dAction),
      stormframeDance: validateStormframeName(source.stormframeDance),
      stormframeExpression: validateStormframeName(source.stormframeExpression),
      stormframeAudioLinkEnabled: source.stormframeAudioLinkEnabled === undefined ? false : source.stormframeAudioLinkEnabled as boolean,
      durationMs: source.durationMs === undefined ? 6000 : Number(source.durationMs),
      audioUri: validateAudioUri(source.audioUri),
      volume: source.volume === undefined ? 0.8 : Number(source.volume),
      visualUri: validateVisualUri(source.visualUri),
      accent: source.accent === undefined ? '#54F2EB' : String(source.accent),
      design: validateTwitchAlertDesign(source.design),
      alertVariants: validateAlertVariants(source.alertVariants),
      custom: true,
      updatedAt: new Date().toISOString()
    });
    this.alerts.push(alert);
    await this.persist();
    return copy(alert);
  }

  async remove(id: string): Promise<boolean> {
    const index = this.alerts.findIndex((entry) => entry.id === id);
    if (index < 0) return false;
    if (!this.alerts[index].custom || seedIds.has(id)) throw new Error('Bundled Twitch Alerts cannot be deleted. They can be disabled instead.');
    this.alerts.splice(index, 1);
    await this.persist();
    return true;
  }

  private async persist(): Promise<void> {
    await mkdir(this.dataDirectory, { recursive: true });
    const temporaryPath = `${this.documentPath}.tmp`;
    await writeFile(temporaryPath, `${JSON.stringify({ schemaVersion: 1, alerts: this.alerts, updatedAt: new Date().toISOString() }, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
    await rename(temporaryPath, this.documentPath);
  }
}
