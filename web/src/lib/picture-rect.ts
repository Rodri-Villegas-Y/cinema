/**
 * Where the picture really is inside the player stage.
 *
 * `<video>` fills the stage with `object-fit: contain`, so a film that is not
 * 16:9 does not fill the element: a 2.4:1 film (1920x800) is letterboxed and a
 * 4:3 one is pillarboxed. The browser paints native `::cue` text at the bottom
 * of the *element*, which for a letterboxed film is the black bar under the
 * picture — that is exactly the bug in L26. These helpers give the overlay the
 * real rectangle of the picture, so the cue lands on the film and not under it.
 *
 * Pure: the component supplies the measured stage box and the video's
 * `videoWidth`/`videoHeight`; no DOM here, so the geometry is table-tested.
 */

export interface Size {
  width: number;
  height: number;
}

export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Cue inset above the picture's bottom edge, as a share of its height. */
export const CUE_INSET_RATIO = 0.06;

/** …but never closer than this to the picture's bottom edge. */
export const CUE_MIN_INSET_PX = 24;

/** Air between the cue box and the control bar while the controls show. */
export const CUE_CONTROL_GAP_PX = 16;

/** Share of the picture width the cue box may use. */
export const CUE_MAX_WIDTH_RATIO = 0.9;

export interface SubtitleBottomOptions {
  /** The overlay controls are on screen and must not cover the cue. */
  controlsVisible: boolean;
  /** Measured height of the control bar, in CSS px. */
  controlsHeight: number;
}

/** `NaN`/`Infinity` (and anything else unusable) becomes `fallback`. */
function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

/**
 * The displayed picture box inside `container` for `object-fit: contain`.
 *
 * Returns the whole container when the video size is unknown (0 or `NaN`,
 * i.e. before `loadedmetadata`), so the overlay has a sane box from the first
 * frame and simply corrects itself once the real size arrives.
 */
export function pictureRect(container: Size, video: Size): Rect {
  const width = Math.max(0, finiteOr(container.width, 0));
  const height = Math.max(0, finiteOr(container.height, 0));
  const full: Rect = { left: 0, top: 0, width, height };

  const videoWidth = finiteOr(video.width, 0);
  const videoHeight = finiteOr(video.height, 0);
  if (!(videoWidth > 0) || !(videoHeight > 0)) return full;
  if (!(width > 0) || !(height > 0)) return full;

  const scale = Math.min(width / videoWidth, height / videoHeight);
  const shownWidth = videoWidth * scale;
  const shownHeight = videoHeight * scale;
  return {
    left: (width - shownWidth) / 2,
    top: (height - shownHeight) / 2,
    width: shownWidth,
    height: shownHeight,
  };
}

/**
 * The CSS `bottom` offset (px, measured from the stage's bottom edge) of the
 * cue box: inside the picture, ~6 % of its height above its bottom edge (24 px
 * at least), and pushed above the control bar while the controls are visible.
 */
export function subtitleBottom(
  container: Size,
  picture: Rect,
  options: SubtitleBottomOptions,
): number {
  const stageHeight = Math.max(0, finiteOr(container.height, 0));
  const pictureTop = finiteOr(picture.top, 0);
  const pictureHeight = Math.max(0, finiteOr(picture.height, 0));
  const pictureBottom = pictureTop + pictureHeight;
  // The black bar under the picture: the cue starts above it.
  const belowPicture = Math.max(0, stageHeight - pictureBottom);

  const wantedInset = Math.max(
    CUE_MIN_INSET_PX,
    pictureHeight * CUE_INSET_RATIO,
  );
  // A tiny stage cannot honour the 24 px floor without leaving the picture.
  const inset = Math.min(wantedInset, pictureHeight);
  let bottom = belowPicture + inset;

  if (options.controlsVisible) {
    const controls = Math.max(0, finiteOr(options.controlsHeight, 0));
    bottom = Math.max(bottom, controls + CUE_CONTROL_GAP_PX);
  }

  // Never place the box outside the stage, whatever the numbers said.
  return Math.max(0, Math.min(bottom, stageHeight));
}

/** Widest the cue box may get: most of the picture, not of the stage. */
export function subtitleMaxWidth(picture: Rect): number {
  return Math.max(0, finiteOr(picture.width, 0)) * CUE_MAX_WIDTH_RATIO;
}
