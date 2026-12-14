/**
 * Subtitle type size, from the height of the picture it sits on.
 *
 * 4.6 % of the picture height is the TV/PC scale (~1.7rem for a 16:9 film at
 * the reference viewport). The 1.2rem floor that keeps it readable on a TV is
 * wrong on a phone, where it is ~2.5x the proportional size, so a phone gets
 * a small absolute floor instead. The ceiling is the same on both.
 */
export const CUE_FONT_RATIO = 0.046;
export const CUE_MIN_REM = 1.2;
export const CUE_MAX_REM = 2.2;
/** Smallest comfortable subtitle on a phone held at arm's length. */
export const CUE_PHONE_MIN_PX = 12;

function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

/**
 * @param pictureHeight picture height in CSS px
 * @param rootPx computed root font size in CSS px (1rem)
 * @param phone true in phone mode (see lib/use-phone.ts)
 */
export function cueFontSize(
  pictureHeight: number,
  rootPx: number,
  phone: boolean,
): number {
  const root = finiteOr(rootPx, 16);
  const min = phone ? CUE_PHONE_MIN_PX : CUE_MIN_REM * root;
  const max = CUE_MAX_REM * root;
  const wanted = Math.max(0, finiteOr(pictureHeight, 0)) * CUE_FONT_RATIO;
  return Math.min(max, Math.max(min, wanted));
}
