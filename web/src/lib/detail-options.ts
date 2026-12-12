/**
 * The movie detail keeps its main buttons in view (Play or Download, library,
 * add to list, Trailer, Back) and puts every other action in one "+ Options" menu.
 * Which of those actions exist depends on the movie, so the choice lives here
 * as a pure function; DetailScreen only maps each id to its handler.
 */
export type DetailOptionId =
  | 'watched'
  | 'upgrade'
  | 'choose'
  | 'advanced'
  | 'subtitles';

export interface DetailOptionState {
  /** The movie has a ready library file (mediaState `ready`). */
  playable: boolean;
  /** Subtitles are `none`/`failed` and can be searched again. */
  retryable: boolean;
}

export function detailOptionIds(state: DetailOptionState): DetailOptionId[] {
  const ids: DetailOptionId[] = ['watched'];
  // A playable movie swaps its file; any other one picks a release to fetch.
  if (state.playable) ids.push('upgrade', 'choose');
  else ids.push('advanced');
  if (state.retryable) ids.push('subtitles');
  return ids;
}
