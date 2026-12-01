/**
 * Capability service (T15, L45) — the server's hardware tier, derived from
 * the config and a worker-reported whisper device, with a user override.
 *
 * `tier` drives the quality profile's codec preference (a CPU tier prefers
 * H.264 so playback remuxes instead of software-transcoding HEVC).
 */

import type { SettingsStore } from './settings.js';

export type CapabilityTier = 'gpu' | 'cpu';
export type WhisperDevice = 'cuda' | 'cpu' | 'unknown';

const TIER_KEY = 'capability_tier';
const WHISPER_DEVICE_KEY = 'whisper_device';

export interface Capabilities {
  /** Effective tier: the user override, else the hardware signal. */
  tier(): CapabilityTier;
  /** The worker-reported transcription device, or `unknown` before it posts. */
  whisperDevice(): WhisperDevice;
  /** A CPU tier prefers H.264 releases (remux-only playback). */
  preferH264(): boolean;
  report(): {
    tier: CapabilityTier;
    hardwareTranscode: boolean;
    whisperDevice: WhisperDevice;
    tierSource: 'override' | 'auto';
  };
}

export function createCapabilities(options: {
  settings: SettingsStore;
  hardwareTranscode: boolean;
}): Capabilities {
  const { settings, hardwareTranscode } = options;

  function tier(): CapabilityTier {
    const override = settings.get(TIER_KEY);
    if (override === 'gpu' || override === 'cpu') return override;
    return hardwareTranscode ? 'gpu' : 'cpu';
  }

  function tierSource(): 'override' | 'auto' {
    const override = settings.get(TIER_KEY);
    return override === 'gpu' || override === 'cpu' ? 'override' : 'auto';
  }

  function whisperDevice(): WhisperDevice {
    const device = settings.get(WHISPER_DEVICE_KEY);
    return device === 'cuda' || device === 'cpu' ? device : 'unknown';
  }

  return {
    tier,
    whisperDevice,
    preferH264: () => tier() === 'cpu',
    report: () => ({
      tier: tier(),
      hardwareTranscode,
      whisperDevice: whisperDevice(),
      tierSource: tierSource(),
    }),
  };
}
