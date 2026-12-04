/**
 * Detail-screen presentation rules (T3).
 *
 * Everything the `/movie/{id}` screen decides about its data lives here as a
 * pure function, so the rules S10, S11, S14 and S15 state can be tested
 * without a browser: how a runtime reads, when an original title is worth a
 * line, which cast members are "main", and when the synopsis needs a toggle.
 */

import type { CastMember } from './api';
import { browseHref } from './routes';

/** How many billed cast members the "Main cast" row shows (S14). */
export const MAIN_CAST_LIMIT = 10;

/**
 * `132` → `2 h 12 min`, `58` → `58 min`, `120` → `2 h`; `null` when TMDB has
 * no usable runtime, so the caller renders nothing at all (S11).
 */
export function formatRuntime(minutes: number | null | undefined): string | null {
  if (typeof minutes !== 'number' || !Number.isFinite(minutes)) return null;
  const total = Math.round(minutes);
  if (total <= 0) return null;

  const hours = Math.floor(total / 60);
  const rest = total % 60;
  if (hours === 0) return `${rest} min`;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

/** What the two titles mean for a person: same words, different spelling. */
function sameTitle(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/**
 * The line under the title, or `null` when it would only repeat the title
 * (S10): `Título original: 기생충`. A difference in capitalisation or padding
 * is not a difference worth a line.
 */
export function originalTitleLine(
  title: string,
  originalTitle: string | null | undefined,
): string | null {
  const original = (originalTitle ?? '').trim();
  if (original === '') return null;
  if (sameTitle(title, original)) return null;
  return `Título original: ${original}`;
}

/**
 * The "Main cast" list: billed first, capped (S14). The backend already sends
 * it ordered and capped; ordering again here keeps the screen correct if the
 * payload ever arrives in another order, and costs one sort of ten rows.
 */
export function topCast(
  cast: readonly CastMember[] | null | undefined,
  limit = MAIN_CAST_LIMIT,
): CastMember[] {
  return [...(cast ?? [])]
    .sort((a, b) => a.order - b.order)
    .slice(0, limit);
}

/** `Song Kang-ho` → `SK`: the avatar fallback when there is no photo (S14). */
export function castInitials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '';
  return words
    .slice(0, 2)
    .map((word) => word[0]?.toUpperCase() ?? '')
    .join('');
}

/** A cast member's Browse link: every movie with that person (S14, S16). */
export function movieCastHref(person: { id: number; name: string }): string {
  return browseHref({ cast: { id: person.id, name: person.name } });
}

/** A director's Browse link (S14, S17). */
export function movieDirectorHref(person: { id: number; name: string }): string {
  return browseHref({ director: { id: person.id, name: person.name } });
}

/** Lines the synopsis is collapsed to before "Show more" (S15). */
export const SYNOPSIS_LINES = 3;

/**
 * Whether the collapsed synopsis is actually cut (S15): the button may only
 * appear when there is more text to reveal. Both numbers are CSS pixels of
 * the same clamped element, with a one-pixel tolerance for rounding.
 */
export function synopsisOverflows(box: {
  scrollHeight: number;
  clientHeight: number;
}): boolean {
  return box.scrollHeight - box.clientHeight > 1;
}

/** A plain YouTube video id; anything else never reaches an iframe `src`. */
const YOUTUBE_KEY = /^[A-Za-z0-9_-]{6,20}$/;

/**
 * The trailer modal's iframe URL (S20): the privacy-friendly YouTube domain,
 * autoplay on open, no related videos from other channels. `null` when the
 * movie has no trailer, so the "Trailer" button is simply not there.
 */
export function trailerEmbedUrl(key: string | null | undefined): string | null {
  if (!key || !YOUTUBE_KEY.test(key)) return null;
  return `https://www.youtube-nocookie.com/embed/${key}?autoplay=1&rel=0&modestbranding=1`;
}
