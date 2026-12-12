import { useEffect, useState } from 'react';

/**
 * Phone mode: a narrow screen, or a touch device turned landscape (a phone on
 * its side is wider than 600 px but under 500 px tall). styles.css repeats
 * these two conditions in its phone blocks; keep them in step.
 */
export const PHONE_QUERY =
  '(max-width: 600px), (max-height: 500px) and (pointer: coarse)';

function matches(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(PHONE_QUERY).matches
    : false;
}

export function usePhone(): boolean {
  const [phone, setPhone] = useState(matches);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const list = window.matchMedia(PHONE_QUERY);
    const sync = () => setPhone(list.matches);
    sync();
    // Safari < 14 (older webOS TVs) only has the deprecated addListener.
    if (typeof list.addEventListener === 'function') {
      list.addEventListener('change', sync);
      return () => list.removeEventListener('change', sync);
    }
    list.addListener?.(sync);
    return () => list.removeListener?.(sync);
  }, []);
  return phone;
}
