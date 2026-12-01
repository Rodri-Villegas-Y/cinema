/**
 * Painting the active cues into the player's own overlay.
 *
 * Native `<track>` rendering is disabled on purpose (its cues land at the
 * bottom of the `<video>` element, i.e. in the black bar under a wide film,
 * L26). The `<track>` stays `hidden`, so the browser still loads the cues and
 * still fires `cuechange`; this module turns `track.activeCues` into DOM.
 *
 * `cueLines` is pure and unit-tested (`test/cues.test.ts`); `paintActiveCues`
 * touches the DOM only through the box it is given.
 */

/** Run of cue text turned into `getCueAsHTML`-free lines (the fallback). */
export function cueLines(text: string | null | undefined): string[] {
  if (typeof text !== 'string') return [];
  return text
    .split(/\r\n|\r|\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '');
}

/**
 * The bits of a `TextTrackCue` we use. `getCueAsHTML()` is a `VTTCue` method
 * (it keeps `<i>`/`<b>`/`<c>` markup); the text fallback covers anything that
 * does not have it.
 */
interface CueLike {
  text?: string | null;
  getCueAsHTML?: () => DocumentFragment;
}

/** Replace the overlay's content with the cues active right now. */
export function paintActiveCues(
  box: HTMLElement,
  track: TextTrack | null,
): void {
  const doc = box.ownerDocument;
  box.textContent = '';

  const active = track?.activeCues;
  if (!active) return;

  for (const entry of Array.from(active)) {
    const cue = entry as unknown as CueLike;
    const block = doc.createElement('div');
    block.className = 'player__cue';

    const fragment =
      typeof cue.getCueAsHTML === 'function' ? cue.getCueAsHTML() : null;
    if (fragment && fragment.childNodes.length > 0) {
      block.appendChild(fragment);
    } else {
      for (const line of cueLines(cue.text)) {
        const row = doc.createElement('div');
        row.className = 'player__cue-line';
        row.textContent = line;
        block.appendChild(row);
      }
    }

    // A cue that carries no text paints nothing at all.
    if (block.firstChild) box.appendChild(block);
  }
}
