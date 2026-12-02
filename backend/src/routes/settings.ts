/**
 * Settings, storage and capabilities routes (T15, L45).
 *
 * - `GET/PUT /api/settings` — the user-editable overrides (quality profile,
 *   subtitle languages, capability tier, minimum free space, UI theme).
 * - `GET /api/storage` — disk usage of the library volume + the guard state.
 * - `GET /api/capabilities` — the resolved hardware tier and whisper device.
 */

import { z } from 'zod';
import type { FastifyError, FastifyPluginAsync, FastifyReply } from 'fastify';
import { QUALITY_PROFILES, type QualityProfile } from '../quality.js';
import type { Capabilities } from '../capabilities.js';
import {
  DEFAULT_UI_THEME,
  UI_THEMES,
  UI_THEME_KEY,
  isUiTheme,
  type SettingsStore,
} from '../settings.js';
import type { Storage } from '../storage.js';
import type { RequireAuth } from '../auth-plugin.js';

const QUALITY_KEY = 'quality_profile';
const LANGUAGES_KEY = 'subtitle_languages';
const TIER_KEY = 'capability_tier';
const MIN_FREE_KEY = 'min_free_gb';
const WHISPER_DEVICE_KEY = 'whisper_device';

const TIERS = ['auto', 'gpu', 'cpu'] as const;
const LANGUAGE_CODE = /^[a-z]{2,3}$/;

export interface SettingsOptions {
  settings: SettingsStore;
  storage: Storage;
  capabilities: Capabilities;
  requireAuth: RequireAuth;
  defaultQualityProfile: QualityProfile;
  defaultSubtitleLanguages: string[];
}

const PutBody = z.object({
  qualityProfile: z.enum(QUALITY_PROFILES).optional(),
  subtitleLanguages: z.array(z.string().regex(LANGUAGE_CODE)).min(1).optional(),
  capabilityTier: z.enum(TIERS).optional(),
  minFreeGb: z.number().min(0).max(100_000).optional(),
  uiTheme: z.enum(UI_THEMES).optional(),
});

class InvalidRequest extends Error {}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) throw new InvalidRequest('invalid request');
  return result.data;
}

function storedLanguages(
  settings: SettingsStore,
  defaults: string[],
): string[] {
  const stored = settings.get(LANGUAGES_KEY);
  if (stored === null) return defaults;
  const codes = stored
    .split(',')
    .map((code) => code.trim().toLowerCase())
    .filter((code) => LANGUAGE_CODE.test(code));
  return codes.length > 0 ? codes : defaults;
}

export const settingsRoutes: FastifyPluginAsync<SettingsOptions> = async (
  app,
  options,
) => {
  const { settings, storage, capabilities, requireAuth } = options;
  const defaultQualityProfile = options.defaultQualityProfile;
  const defaultSubtitleLanguages = options.defaultSubtitleLanguages;

  app.addHook('preHandler', requireAuth);

  app.setErrorHandler((err: FastifyError, _req, reply: FastifyReply) => {
    if (err instanceof InvalidRequest) {
      return reply.status(400).send({ error: 'invalid_request' });
    }
    return reply.status(500).send({ error: 'internal' });
  });

  app.get('/settings', async () => {
    const storedTier = settings.get(TIER_KEY);
    const storedTheme = settings.get(UI_THEME_KEY);
    return {
      qualityProfile:
        settings.get(QUALITY_KEY) ?? defaultQualityProfile,
      subtitleLanguages: storedLanguages(settings, defaultSubtitleLanguages),
      capabilityTier: storedTier === 'gpu' || storedTier === 'cpu'
        ? storedTier
        : 'auto',
      minFreeGb: storage.minFreeGb(),
      // The theme is server-wide: every device reads it here (T10, S1).
      uiTheme: isUiTheme(storedTheme) ? storedTheme : DEFAULT_UI_THEME,
    };
  });

  app.put('/settings', async (req, reply) => {
    const body = parse(PutBody, req.body ?? {});
    if (body.qualityProfile !== undefined) {
      settings.set(QUALITY_KEY, body.qualityProfile);
    }
    if (body.subtitleLanguages !== undefined) {
      settings.set(
        LANGUAGES_KEY,
        body.subtitleLanguages.map((code) => code.trim().toLowerCase()).join(','),
      );
    }
    if (body.capabilityTier !== undefined) {
      settings.set(TIER_KEY, body.capabilityTier);
    }
    if (body.minFreeGb !== undefined) {
      settings.set(MIN_FREE_KEY, String(body.minFreeGb));
    }
    if (body.uiTheme !== undefined) {
      settings.set(UI_THEME_KEY, body.uiTheme);
    }
    return reply.status(204).send();
  });

  app.get('/storage', async () => {
    const usage = await storage.diskUsage();
    const minFreeGb = storage.minFreeGb();
    return {
      totalBytes: usage.totalBytes,
      freeBytes: usage.freeBytes,
      usedBytes: usage.usedBytes,
      mediaBytes: usage.mediaBytes,
      torrentsBytes: usage.torrentsBytes,
      minFreeGb,
      belowGuard: usage.freeBytes < minFreeGb * 1024 ** 3,
    };
  });

  app.get('/capabilities', async () => capabilities.report());
};

export { WHISPER_DEVICE_KEY };
