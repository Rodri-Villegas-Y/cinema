import { describe, it, expect } from 'vitest';
import { cueLines } from '../src/lib/cues';

describe('cueLines', () => {
  it('splits a cue on every line break it may carry', () => {
    expect(cueLines('one\ntwo')).toEqual(['one', 'two']);
    expect(cueLines('one\r\ntwo\rthree')).toEqual(['one', 'two', 'three']);
  });

  it('drops blank lines and the spaces around a line', () => {
    expect(cueLines('  one  \n\n\ttwo\t\n')).toEqual(['one', 'two']);
  });

  it('keeps the spacing inside a line', () => {
    expect(cueLines('a  b')).toEqual(['a  b']);
  });

  it('is empty for missing or empty text', () => {
    expect(cueLines('')).toEqual([]);
    expect(cueLines('  \n ')).toEqual([]);
    expect(cueLines(null)).toEqual([]);
    expect(cueLines(undefined)).toEqual([]);
  });
});
