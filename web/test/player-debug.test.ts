import { describe, expect, it } from 'vitest';
import { debugDetails } from '../src/lib/player-debug';

describe('playback diagnostics', () => {
  it('reports safe error fields without exposing arbitrary messages', () => {
    expect(debugDetails('hls', 'hls', 'networkError', 'manifestLoadError', 404, 3)).toBe('stage=hls; mode=hls; type=networkError; detail=manifestLoadError; HTTP=404; media=3');
    expect(debugDetails('hls', 'hls.js', 'networkError', 'manifestLoadError', 404, 3)).toBe('stage=hls; mode=hls.js; type=networkError; detail=manifestLoadError; HTTP=404; media=3');
    expect(debugDetails('hls', 'hls', 'https://secret/token', undefined, undefined, undefined)).not.toContain('secret');
  });
});
