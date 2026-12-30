import { describe, it, expect } from 'vitest';
import {
  AUDIO_TRACK_STORAGE_PREFIX,
  MAX_AUDIO_CORRECTIONS,
  audioCardText,
  channelLabel,
  defaultAudioIndex,
  languageName,
  nextAudioRequest,
  readAudioIndex,
  readAudioKey,
  resolveAudioIndex,
  saveAudioIndex,
  trackKey,
  type AudioRequest,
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

describe('audioCardText', () => {
  const card = (label: string, language: string | null) =>
    audioCardText({ ...ENGLISH, label, language, isDefault: false });

  it.each([
    ['English 5.1 (US unrated) - AAC - Por defecto', 'eng', 'English 5.1', 'US unrated · AAC'],
    ['English Stereo (UK unrated) - AAC', 'eng', 'English Stereo', 'UK unrated · AAC'],
    ['English (with Japanese score) - AAC - Stereo', 'eng', 'English', 'with Japanese score · AAC Stereo'],
    ['Japanese (Stereo) - AAC', 'jpn', 'Japanese', 'AAC Stereo'],
    ['Isolated Japanese Score - AAC - Stereo', 'jpn', 'Isolated Japanese Score', 'AAC Stereo'],
  ])('splits "%s"', (label, language, title, detail) => {
    expect(card(label, language)).toEqual({ title, detail });
  });

  it('adds the language when the title does not name it', () => {
    expect(card('Director commentary - AAC - Stereo', 'eng')).toEqual({
      title: 'Director commentary',
      detail: 'English · AAC Stereo',
    });
  });

  it('titles an unlabelled track with its language', () => {
    expect(audioCardText(SPANISH)).toEqual({ title: 'Spanish', detail: 'AC3 5.1' });
  });

  it('manages without a language', () => {
    expect(card('Commentary - AAC - Stereo', null)).toEqual({
      title: 'Commentary',
      detail: 'AAC Stereo',
    });
    expect(audioCardText({ ...SPANISH, language: null, index: 4 })).toEqual({
      title: 'Track 4',
      detail: 'AC3 5.1',
    });
  });

  it('drops the codec, layout and default parts of an AC3 5.1 label', () => {
    expect(
      audioCardText({ ...SPANISH, label: 'Spanish - Dolby Digital - 5.1 - Default' }),
    ).toEqual({ title: 'Spanish', detail: 'AC3 5.1' });
  });

  it('repeats nothing the title already says', () => {
    expect(audioCardText(ENGLISH)).toEqual({ title: 'English AAC', detail: 'Stereo' });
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

describe('the remembered track after the indexes moved', () => {
  // Jellyfin numbers a sidecar subtitle first: adding one shifts every track.
  const shifted = [
    { ...ENGLISH, index: 2 },
    { ...SPANISH, index: 3 },
  ];

  it('stores the identity next to the index', () => {
    const store = memoryStore();
    saveAudioIndex(store, 7, SPANISH.index, trackKey(SPANISH));

    expect(readAudioIndex(store, 7)).toBe(2);
    expect(readAudioKey(store, 7)).toBe(trackKey(SPANISH));

    saveAudioIndex(store, 7, null);
    expect(readAudioIndex(store, 7)).toBeNull();
    expect(readAudioKey(store, 7)).toBeNull();
  });

  const wanted = trackKey(SPANISH);

  it('plays the answer while the track there is the wanted one', () => {
    expect(
      nextAudioRequest([ENGLISH, SPANISH], 2, { index: 2, key: wanted }),
    ).toBeNull();
  });

  it('follows the track to its new index', () => {
    expect(nextAudioRequest(shifted, 2, { index: 2, key: wanted })).toEqual({
      index: 3,
      key: wanted,
      corrections: 1,
    });
  });

  it('finds it from the default answer, asked when the old index is gone', () => {
    // A removed sidecar: the last track was 3 and the file now ends at 2.
    expect(
      nextAudioRequest([ENGLISH, SPANISH], 1, { index: null, key: wanted }),
    ).toEqual({ index: 2, key: wanted, corrections: 1 });
  });

  it('plays the default when the default is the wanted track', () => {
    expect(
      nextAudioRequest([ENGLISH, SPANISH], 1, {
        index: null,
        key: trackKey(ENGLISH),
      }),
    ).toBeNull();
  });

  it('asks for the default, once, when the file no longer has the track', () => {
    const next = nextAudioRequest([ENGLISH], 1, { index: 1, key: wanted });
    expect(next).toEqual({ index: null, key: wanted, corrections: 1 });
    expect(nextAudioRequest([ENGLISH], 1, next!)).toBeNull();
  });

  it('never asks again for exactly what was just asked', () => {
    expect(
      nextAudioRequest([ENGLISH, SPANISH], 1, { index: 2, key: wanted }),
    ).toBeNull();
  });

  it('gives up when the indexes never settle', () => {
    let request: AudioRequest | null = { index: 2, key: wanted };
    let asked = 0;
    while (request && asked < 50) {
      asked += 1;
      const tracks = [ENGLISH, { ...SPANISH, index: asked % 2 ? 3 : 2 }];
      request = nextAudioRequest(tracks, 1, request);
    }
    expect(asked).toBe(MAX_AUDIO_CORRECTIONS + 1);
  });

  it('trusts the index of a choice stored without identity', () => {
    const store = memoryStore();
    store.setItem(`${AUDIO_TRACK_STORAGE_PREFIX}7`, '2');

    expect(readAudioIndex(store, 7)).toBe(2);
    expect(readAudioKey(store, 7)).toBeNull();
    expect(nextAudioRequest(shifted, 2, { index: 2, key: null })).toBeNull();
    expect(nextAudioRequest(shifted, 2, { index: null, key: null })).toBeNull();
  });
});
