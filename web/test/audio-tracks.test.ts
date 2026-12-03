import { describe, it, expect } from 'vitest';
import {
  AUDIO_TRACK_STORAGE_PREFIX,
  audioTrackDetail,
  audioTrackLabel,
  channelLabel,
  defaultAudioIndex,
  languageName,
  readAudioIndex,
  resolveAudioIndex,
  saveAudioIndex,
  type AudioTrack,
} from '../src/lib/audio-tracks';
import { AUDIO_STORAGE_KEY, type KeyValueStore } from '../src/lib/volume';

/** The default track of the example file (English AAC stereo). */
const ENGLISH: AudioTrack = {
  index: 1,
  language: 'eng',
  label: 'English AAC - Stereo',
  codec: 'aac',
  channels: 2,
  isDefault: true,
};

/** The original-language track, second in Jellyfin's order (S2's example). */
const SPANISH: AudioTrack = {
  index: 2,
  language: 'spa',
  label: '',
  codec: 'ac3',
  channels: 6,
  isDefault: false,
};

function memoryStore(): KeyValueStore & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

describe('languageName', () => {
  it('names 2- and 3-letter codes', () => {
    expect(languageName('eng')).toBe('English');
    expect(languageName('en')).toBe('English');
    expect(languageName('kor')).toBe('Korean');
    expect(languageName('EAC')).toBeNull();
    expect(languageName('spa')).toBe('Spanish');
  });

  it('ignores the region and the case', () => {
    expect(languageName('pt-BR')).toBe('Portuguese');
    expect(languageName('ES_es')).toBe('Spanish');
  });

  it('answers null for an unknown or absent code', () => {
    expect(languageName('und')).toBeNull();
    expect(languageName('klingon')).toBeNull();
    expect(languageName('')).toBeNull();
    expect(languageName(null)).toBeNull();
    expect(languageName(undefined)).toBeNull();
  });
});

describe('channelLabel', () => {
  it('names the layouts a film actually uses', () => {
    expect(channelLabel(1)).toBe('Mono');
    expect(channelLabel(2)).toBe('Stereo');
    expect(channelLabel(6)).toBe('5.1');
    expect(channelLabel(8)).toBe('7.1');
  });

  it('falls back to the raw count, and stays quiet when unknown', () => {
    expect(channelLabel(3)).toBe('3 ch');
    expect(channelLabel(0)).toBe('');
    expect(channelLabel(-2)).toBe('');
  });
});

describe('audioTrackLabel', () => {
  it('uses the backend label', () => {
    expect(audioTrackLabel(ENGLISH)).toBe('English AAC - Stereo');
  });

  it('falls back to the language name, then to the index', () => {
    expect(audioTrackLabel(SPANISH)).toBe('Spanish');
    expect(
      audioTrackLabel({ ...SPANISH, language: null, index: 4 }),
    ).toBe('Track 4');
  });
});

describe('audioTrackDetail', () => {
  it('composes language, codec and channels', () => {
    expect(audioTrackDetail(ENGLISH)).toBe('English · AAC Stereo');
    expect(audioTrackDetail(SPANISH)).toBe('Spanish · AC3 5.1');
  });

  it('drops the parts the file does not declare', () => {
    expect(
      audioTrackDetail({ ...ENGLISH, language: null, channels: 6 }),
    ).toBe('AAC 5.1');
    expect(audioTrackDetail({ ...ENGLISH, language: null, codec: '' })).toBe(
      'Stereo',
    );
    expect(
      audioTrackDetail({ ...ENGLISH, language: null, codec: '', channels: 0 }),
    ).toBe('');
  });
});

describe('defaultAudioIndex', () => {
  it('prefers the stream Jellyfin flags as default', () => {
    expect(defaultAudioIndex([SPANISH, ENGLISH])).toBe(1);
  });

  it('takes the first one when nothing is flagged', () => {
    expect(
      defaultAudioIndex([
        { ...SPANISH, isDefault: false },
        { ...ENGLISH, isDefault: false },
      ]),
    ).toBe(2);
  });

  it('answers null for a file without audio', () => {
    expect(defaultAudioIndex([])).toBeNull();
  });
});

describe('resolveAudioIndex', () => {
  const tracks = [ENGLISH, SPANISH];

  it('keeps a remembered index the file still has', () => {
    expect(resolveAudioIndex(tracks, 2)).toBe(2);
    expect(resolveAudioIndex(tracks, 1)).toBe(1);
  });

  it('falls back to the default when the remembered index is gone', () => {
    expect(resolveAudioIndex(tracks, 7)).toBe(1);
    expect(resolveAudioIndex(tracks, null)).toBe(1);
    expect(resolveAudioIndex(tracks, -1)).toBe(1);
    expect(resolveAudioIndex(tracks, 1.5)).toBe(1);
    expect(resolveAudioIndex(tracks, Number.NaN)).toBe(1);
  });

  it('answers null when the file has no audio track', () => {
    expect(resolveAudioIndex([], 2)).toBeNull();
  });
});

describe('the remembered track per movie', () => {
  it('keeps one key per item and reads it back', () => {
    const store = memoryStore();
    saveAudioIndex(store, 7, 2);
    saveAudioIndex(store, 8, 3);

    expect(readAudioIndex(store, 7)).toBe(2);
    expect(readAudioIndex(store, 8)).toBe(3);
    expect(readAudioIndex(store, 9)).toBeNull();
    expect(store.map.has(`${AUDIO_TRACK_STORAGE_PREFIX}7`)).toBe(true);
  });

  it('uses its own prefix, never the volume preference key', () => {
    expect(AUDIO_TRACK_STORAGE_PREFIX).not.toBe(AUDIO_STORAGE_KEY);
    expect(AUDIO_TRACK_STORAGE_PREFIX).not.toContain(AUDIO_STORAGE_KEY);
  });

  it('forgets the choice on null', () => {
    const store = memoryStore();
    saveAudioIndex(store, 7, 2);
    saveAudioIndex(store, 7, null);

    expect(readAudioIndex(store, 7)).toBeNull();
  });

  it('ignores a stored value that is not a stream index', () => {
    const store = memoryStore();
    for (const raw of ['', 'abc', '-1', '1.5', 'null']) {
      store.map.set(`${AUDIO_TRACK_STORAGE_PREFIX}7`, raw);
      expect(readAudioIndex(store, 7), raw).toBeNull();
    }
    store.map.set(`${AUDIO_TRACK_STORAGE_PREFIX}7`, '12');
    expect(readAudioIndex(store, 7)).toBe(12);
  });

  it('survives a store that throws', () => {
    const throwing: KeyValueStore = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('quota');
      },
    };

    expect(readAudioIndex(throwing, 7)).toBeNull();
    expect(() => saveAudioIndex(throwing, 7, 2)).not.toThrow();
    expect(readAudioIndex(null, 7)).toBeNull();
    expect(() => saveAudioIndex(undefined, 7, 2)).not.toThrow();
  });
});
