import { describe, it, expect } from 'vitest';
import { cueTokens } from '../src/lib/cues';

describe('cueTokens', () => {
  it('keeps plain text as one untagged token', () => {
    expect(cueTokens('hola')).toEqual([{ tag: null, text: 'hola' }]);
    expect(cueTokens('a  b')).toEqual([{ tag: null, text: 'a  b' }]);
  });

  it('keeps the line breaks inside the text', () => {
    expect(cueTokens('uno\ndos')).toEqual([{ tag: null, text: 'uno\ndos' }]);
  });

  it('marks the three tags the overlay allows', () => {
    expect(cueTokens('<i>cursiva</i> <b>negrita</b> <u>sub</u>')).toEqual([
      { tag: 'i', text: 'cursiva' },
      { tag: null, text: ' ' },
      { tag: 'b', text: 'negrita' },
      { tag: null, text: ' ' },
      { tag: 'u', text: 'sub' },
    ]);
  });

  it('follows nesting with a stack', () => {
    expect(cueTokens('<i>a<b>b</b>c</i>')).toEqual([
      { tag: 'i', text: 'a' },
      { tag: 'b', text: 'b' },
      { tag: 'i', text: 'c' },
    ]);
  });

  it('pops everything nested inside the tag that closes', () => {
    expect(cueTokens('<i>a<b>b</i>c')).toEqual([
      { tag: 'i', text: 'a' },
      { tag: 'b', text: 'b' },
      { tag: null, text: 'c' },
    ]);
  });

  it('accepts upper-case tags', () => {
    expect(cueTokens('<I>arriba</I>')).toEqual([{ tag: 'i', text: 'arriba' }]);
  });

  it('turns every other tag into text', () => {
    const text = '<font color="red">rojo</font> <c.yellow>amarillo</c>';
    expect(cueTokens(text)).toEqual([{ tag: null, text }]);
  });

  it('turns an unreadable angle bracket into text', () => {
    expect(cueTokens('1 < 2')).toEqual([{ tag: null, text: '1 < 2' }]);
    expect(cueTokens('a <i')).toEqual([{ tag: null, text: 'a <i' }]);
  });

  it('drops a closing tag that has nothing to close', () => {
    expect(cueTokens('a</i>b')).toEqual([{ tag: null, text: 'ab' }]);
  });

  it('keeps the text of a tag that is never closed', () => {
    expect(cueTokens('<i>a')).toEqual([{ tag: 'i', text: 'a' }]);
  });

  it('is empty for missing or empty text', () => {
    expect(cueTokens('')).toEqual([]);
    expect(cueTokens(null)).toEqual([]);
    expect(cueTokens(undefined)).toEqual([]);
  });
});
