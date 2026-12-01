import { describe, it, expect } from 'vitest';
import { activeCuesAt, cueSignature, parseVtt } from '../src/lib/vtt';

/** What the backend serves for an SRT with `<i>` markup and settings. */
const BACKEND_SAMPLE = [
  'WEBVTT',
  '',
  '00:00:01.000 --> 00:00:03.500',
  'Hola',
  'mundo',
  '',
  '00:01:02.250 --> 00:01:04.000 position:10% align:start',
  '<i>dos</i>',
  '',
  '00:01:04.000 --> 00:01:06.000',
  '<b>tres</b> y <u>cuatro</u>',
  '',
].join('\n');

describe('parseVtt', () => {
  it('reads the shape the backend serves', () => {
    expect(parseVtt(BACKEND_SAMPLE)).toEqual([
      { start: 1, end: 3.5, text: 'Hola\nmundo' },
      { start: 62.25, end: 64, text: '<i>dos</i>' },
      { start: 64, end: 66, text: '<b>tres</b> y <u>cuatro</u>' },
    ]);
  });

  it('reads CRLF line endings and a byte-order mark', () => {
    const text =
      '\uFEFFWEBVTT\r\n\r\n00:00:01.000 --> 00:00:02.000\r\nuno\r\ndos\r\n';

    expect(parseVtt(text)).toEqual([{ start: 1, end: 2, text: 'uno\ndos' }]);
  });

  it('drops cue ids so they never reach the screen', () => {
    const text = [
      'WEBVTT',
      '',
      'intro-1',
      '00:00:01.000 --> 00:00:02.000',
      'uno',
      '',
      '2',
      '00:00:03.000 --> 00:00:04.000',
      'dos',
      '',
    ].join('\n');

    expect(parseVtt(text)).toEqual([
      { start: 1, end: 2, text: 'uno' },
      { start: 3, end: 4, text: 'dos' },
    ]);
  });

  it('keeps the cue text verbatim, markup and inner spacing included', () => {
    const text = [
      'WEBVTT',
      '',
      '00:00:01.000 --> 00:00:02.000',
      '<font color="red">rojo</font>  y  <c.yellow>amarillo</c>',
      '',
    ].join('\n');

    expect(parseVtt(text)[0].text).toBe(
      '<font color="red">rojo</font>  y  <c.yellow>amarillo</c>',
    );
  });

  it('tolerates timestamps without hours and settings on both sides', () => {
    const text = [
      'WEBVTT',
      '',
      '00:01.000 --> 00:02.500 line:0 position:50%',
      'uno',
      '',
      '01:02:03.004 --> 01:02:04.005',
      'dos',
      '',
    ].join('\n');

    expect(parseVtt(text)).toEqual([
      { start: 1, end: 2.5, text: 'uno' },
      { start: 3_723.004, end: 3_724.005, text: 'dos' },
    ]);
  });

  it('sorts the cues by their start', () => {
    const text = [
      'WEBVTT',
      '',
      '00:00:05.000 --> 00:00:06.000',
      'segundo',
      '',
      '00:00:01.000 --> 00:00:02.000',
      'primero',
      '',
    ].join('\n');

    expect(parseVtt(text).map((cue) => cue.text)).toEqual([
      'primero',
      'segundo',
    ]);
  });

  it('is empty for empty input and for a bare header', () => {
    expect(parseVtt('')).toEqual([]);
    expect(parseVtt('   \n\n')).toEqual([]);
    expect(parseVtt('WEBVTT\n\n')).toEqual([]);
    expect(parseVtt('WEBVTT')).toEqual([]);
    expect(parseVtt(null)).toEqual([]);
    expect(parseVtt(undefined)).toEqual([]);
  });

  it('skips header metadata, NOTE, STYLE and REGION blocks', () => {
    const text = [
      'WEBVTT',
      'Kind: captions',
      'Language: es',
      '',
      'NOTE this is a comment',
      'still the comment',
      '',
      'STYLE',
      '::cue { color: yellow }',
      '',
      'REGION',
      'id:fred width:40%',
      '',
      '00:00:01.000 --> 00:00:02.000',
      'uno',
      '',
    ].join('\n');

    expect(parseVtt(text)).toEqual([{ start: 1, end: 2, text: 'uno' }]);
  });

  it('skips a block without a usable timing line', () => {
    const text = [
      'WEBVTT',
      '',
      '00:00:01.000',
      'sin flecha',
      '',
      '00:00:03.000 --> no-es-un-tiempo',
      'roto',
      '',
      '00:00:05.000 --> 00:00:06.000',
      'bueno',
      '',
    ].join('\n');

    expect(parseVtt(text)).toEqual([{ start: 5, end: 6, text: 'bueno' }]);
  });

  it('skips a cue without text', () => {
    const text = [
      'WEBVTT',
      '',
      '00:00:01.000 --> 00:00:02.000',
      '',
      '00:00:03.000 --> 00:00:04.000',
      'dos',
      '',
    ].join('\n');

    expect(parseVtt(text)).toEqual([{ start: 3, end: 4, text: 'dos' }]);
  });
});

describe('activeCuesAt', () => {
  const cues = parseVtt(BACKEND_SAMPLE);

  it('returns the cue the time falls in, half-open at the end', () => {
    expect(activeCuesAt(cues, 1).map((cue) => cue.start)).toEqual([1]);
    expect(activeCuesAt(cues, 2).map((cue) => cue.start)).toEqual([1]);
    expect(activeCuesAt(cues, 3.5)).toEqual([]);
    expect(activeCuesAt(cues, 3.499).map((cue) => cue.start)).toEqual([1]);
  });

  it('is empty before the first cue and after the last one', () => {
    expect(activeCuesAt(cues, 0)).toEqual([]);
    expect(activeCuesAt(cues, -100)).toEqual([]);
    expect(activeCuesAt(cues, 6)).toEqual([]);
    expect(activeCuesAt(cues, 10_000)).toEqual([]);
  });

  it('returns every overlapping cue, in time order', () => {
    const overlapping = parseVtt(
      [
        'WEBVTT',
        '',
        '00:00:01.000 --> 00:00:05.000',
        'larga',
        '',
        '00:00:02.000 --> 00:00:03.000',
        'corta',
        '',
      ].join('\n'),
    );

    expect(activeCuesAt(overlapping, 2.5).map((cue) => cue.text)).toEqual([
      'larga',
      'corta',
    ]);
  });

  it('copes with the file time of a re-based timeline (L32)', () => {
    // media time 600 + shift 6.903 = file time 606.903
    expect(activeCuesAt(cues, 600 + 6.903)).toEqual([]);
    const withCueAt607 = parseVtt(
      ['WEBVTT', '', '00:10:06.500 --> 00:10:08.000', 'la del seek', ''].join(
        '\n',
      ),
    );
    expect(
      activeCuesAt(withCueAt607, 600 + 6.903).map((cue) => cue.text),
    ).toEqual(['la del seek']);
  });

  it('is empty for an empty list or a time it cannot read', () => {
    expect(activeCuesAt([], 1)).toEqual([]);
    expect(activeCuesAt(cues, Number.NaN)).toEqual([]);
  });
});

describe('cueSignature', () => {
  it('is the same for the same cues and different for another set', () => {
    const cues = parseVtt(BACKEND_SAMPLE);
    const again = parseVtt(BACKEND_SAMPLE);

    expect(cueSignature(cues)).toBe(cueSignature(again));
    expect(cueSignature(activeCuesAt(cues, 2))).toBe(
      cueSignature(activeCuesAt(cues, 2.5)),
    );
    expect(cueSignature(activeCuesAt(cues, 2))).not.toBe(
      cueSignature(activeCuesAt(cues, 62.5)),
    );
  });

  it('is empty when nothing is active', () => {
    expect(cueSignature([])).toBe('');
  });
});
