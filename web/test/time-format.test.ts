import { describe, it, expect } from 'vitest';
import { formatDuration, formatTime } from '../src/lib/time-format';

describe('formatTime', () => {
  it('formats sub-hour positions as m:ss', () => {
    expect(formatTime(0)).toBe('0:00');
    expect(formatTime(9)).toBe('0:09');
    expect(formatTime(65)).toBe('1:05');
    expect(formatTime(779)).toBe('12:59');
  });

  it('formats an hour or more as h:mm:ss', () => {
    expect(formatTime(3_600)).toBe('1:00:00');
    expect(formatTime(3_661)).toBe('1:01:01');
    expect(formatTime(7_845)).toBe('2:10:45');
  });

  it('drops fractions of a second instead of rounding up', () => {
    expect(formatTime(59.9)).toBe('0:59');
  });

  it('falls back to 0:00 for values a stream has not produced yet', () => {
    expect(formatTime(Number.NaN)).toBe('0:00');
    expect(formatTime(Number.POSITIVE_INFINITY)).toBe('0:00');
    expect(formatTime(-4)).toBe('0:00');
  });
});

describe('formatDuration', () => {
  it('formats a known duration like a position', () => {
    expect(formatDuration(0)).toBe('0:00');
    expect(formatDuration(5_400)).toBe('1:30:00');
    expect(formatDuration(125)).toBe('2:05');
  });

  it('shows a placeholder while hls.js has no finite duration', () => {
    expect(formatDuration(Number.POSITIVE_INFINITY)).toBe('--:--');
    expect(formatDuration(Number.NaN)).toBe('--:--');
    expect(formatDuration(-1)).toBe('--:--');
  });
});
