import { describe, it, expect } from 'vitest';
import {
  RECONNECT_MAX_MS,
  RECONNECT_MIN_MS,
  liveUrl,
  nextBackoff,
  parseLiveMessage,
} from '../src/lib/live';

describe('liveUrl', () => {
  it('uses ws on http and wss on https, on the page origin', () => {
    expect(liveUrl({ protocol: 'http:', host: '192.168.1.91:8083' })).toBe(
      'ws://192.168.1.91:8083/ws',
    );
    expect(liveUrl({ protocol: 'https:', host: 'cinema.lan' })).toBe(
      'wss://cinema.lan/ws',
    );
  });
});

describe('parseLiveMessage', () => {
  it('parses a pushed event', () => {
    expect(
      parseLiveMessage('{"type":"item.changed","itemId":18,"kind":"updated"}'),
    ).toEqual({ type: 'item.changed', itemId: 18, kind: 'updated' });
  });

  it('ignores anything that is not an event object', () => {
    for (const bad of ['nope', '[]', '{"a":1}', '{"type":3}', '', 42, null]) {
      expect(parseLiveMessage(bad)).toBeNull();
    }
  });
});

describe('nextBackoff', () => {
  it('doubles from one second and is capped', () => {
    let wait = RECONNECT_MIN_MS / 2;
    const seen: number[] = [];
    for (let i = 0; i < 8; i += 1) {
      wait = nextBackoff(wait);
      seen.push(wait);
    }
    expect(seen.slice(0, 4)).toEqual([1000, 2000, 4000, 8000]);
    expect(Math.max(...seen)).toBe(RECONNECT_MAX_MS);
  });
});
