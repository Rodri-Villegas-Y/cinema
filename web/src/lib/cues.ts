/**
 * Painting the active cues into the player's own overlay.
 *
 * Native `<track>` rendering is off (its cues land at the bottom of the
 * `<video>` element, i.e. in the black bar under a wide film, L26) and its
 * timing follows hls.js' media timeline, which is re-based after a seek (L32).
 * So the player parses the WebVTT itself (`lib/vtt.ts`) and draws the cue text
 * here: only `<i>`, `<b>` and `<u>` are honoured, everything else is text. The
 * cues come from a subtitle file, so nothing in them may become live markup.
 *
 * `cueTokens` is pure and unit-tested (`test/cues.test.ts`); `paintCues`
 * touches the DOM only through the box it is given.
 */

/** The only inline tags a cue may use. */
export type CueTag = 'i' | 'b' | 'u';

/** A run of cue text and the tag it sits inside (`null` = no tag). */
export interface CueToken {
  tag: CueTag | null;
  text: string;
}

/** `<i>`, `</i>`, `<B >` …but not `<font color="red">` or `<c.yellow>`. */
const CUE_TAG = /^(\/?)([ibu])$/i;

/**
 * Split cue text into tagged runs.
 *
 * A tag is only recognised when it is exactly `<i>`, `<b>` or `<u>` (with an
 * optional `/` and any case); every other angle-bracket construct stays
 * literal text. Nesting is tracked with a stack, so `<i>a<b>b</b>c</i>` gives
 * runs tagged `i`, `b`, `i`. A closing tag also closes anything nested inside
 * it, and a closing tag that has nothing to close is dropped.
 */
export function cueTokens(text: string | null | undefined): CueToken[] {
  const source = typeof text === 'string' ? text : '';
  const tokens: CueToken[] = [];
  const stack: CueTag[] = [];
  let buffer = '';

  const flush = () => {
    if (buffer === '') return;
    const tag: CueTag | null =
      stack.length === 0 ? null : stack[stack.length - 1];
    const last = tokens[tokens.length - 1];
    if (last && last.tag === tag) last.text += buffer;
    else tokens.push({ tag, text: buffer });
    buffer = '';
  };

  let index = 0;
  while (index < source.length) {
    const open = source.indexOf('<', index);
    if (open === -1) {
      buffer += source.slice(index);
      break;
    }
    buffer += source.slice(index, open);
    const close = source.indexOf('>', open + 1);
    if (close === -1) {
      // No `>` at all: the rest is ordinary text.
      buffer += source.slice(open);
      break;
    }

    const match = CUE_TAG.exec(source.slice(open + 1, close).trim());
    if (!match) {
      buffer += source.slice(open, close + 1);
      index = close + 1;
      continue;
    }

    flush();
    const tag = match[2].toLowerCase() as CueTag;
    if (match[1] === '/') {
      const at = stack.lastIndexOf(tag);
      if (at !== -1) stack.length = at;
    } else {
      stack.push(tag);
    }
    index = close + 1;
  }
  flush();

  return tokens;
}

/**
 * Append cue text to `block`, one `div` per line, with the allowed tags as real
 * elements. Only `textContent` and text nodes are used: a `<script>` or an
 * `<img onerror>` inside a subtitle file ends up on screen as plain text.
 */
function appendCueText(doc: Document, block: HTMLElement, text: string): void {
  let row: HTMLElement | null = null;
  const ensureRow = (): HTMLElement => {
    if (!row) {
      row = doc.createElement('div');
      row.className = 'player__cue-line';
      block.appendChild(row);
    }
    return row;
  };

  for (const token of cueTokens(text)) {
    const lines = token.text.split('\n');
    for (let index = 0; index < lines.length; index += 1) {
      // A newline ends the row, so the next run starts on a fresh one.
      if (index > 0) row = null;
      const line = lines[index];
      if (line === '') continue;
      const target = ensureRow();
      if (token.tag) {
        const element = doc.createElement(token.tag);
        element.textContent = line;
        target.appendChild(element);
      } else {
        target.appendChild(doc.createTextNode(line));
      }
    }
  }
}

/** Replace the overlay's content with the cues active right now. */
export function paintCues(box: HTMLElement, cues: readonly { text: string }[]) {
  const doc = box.ownerDocument;
  box.textContent = '';

  for (const cue of cues) {
    const block = doc.createElement('div');
    block.className = 'player__cue';
    appendCueText(doc, block, cue.text);
    // A cue that carries no text paints nothing at all.
    if (block.firstChild) box.appendChild(block);
  }
}
