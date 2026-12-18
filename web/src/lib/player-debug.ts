/** Keep diagnostic output limited to non-sensitive identifiers and numeric codes. */
export function debugDetails(stage: string, mode: string, type?: string, detail?: string, http?: number, media?: number): string {
  const safe = (value: string | undefined) => value && /^[a-zA-Z][a-zA-Z0-9._-]{0,63}$/.test(value) ? value : 'unknown';
  return `stage=${safe(stage)}; mode=${safe(mode)}; type=${safe(type)}; detail=${safe(detail)}; HTTP=${Number.isInteger(http) ? http : 'unknown'}; media=${Number.isInteger(media) ? media : 'unknown'}`;
}
