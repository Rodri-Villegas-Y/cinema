/**
 * Live updates over the backend's authenticated `/ws` channel (L53).
 *
 * The backend pushes `item.changed` (any write to a library item),
 * `item.event` (a new activity line), `item.subtitles` and `item.progress`.
 * Pages do not patch themselves from the payload: they just refetch, so the
 * REST API stays the single source of truth and a missed message is harmless.
 *
 * One shared socket serves every subscriber; it opens with the first one,
 * reconnects with a capped backoff and closes with the last.
 */

import { useEffect, useRef, useState } from 'react';

export interface LiveEvent {
  type: string;
  itemId?: number;
  [key: string]: unknown;
}

export type LiveListener = (event: LiveEvent) => void;

/** `/ws` on the page's own origin, `wss` under https. */
export function liveUrl(loc: { protocol: string; host: string }): string {
  const scheme = loc.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${scheme}//${loc.host}/ws`;
}

/** A pushed message as an event, or `null` for anything malformed. */
export function parseLiveMessage(data: unknown): LiveEvent | null {
  if (typeof data !== 'string') return null;
  try {
    const value: unknown = JSON.parse(data);
    if (
      typeof value === 'object' &&
      value !== null &&
      typeof (value as { type?: unknown }).type === 'string'
    ) {
      return value as LiveEvent;
    }
  } catch {
    /* not JSON */
  }
  return null;
}

export const RECONNECT_MIN_MS = 1000;
export const RECONNECT_MAX_MS = 15000;

/** 1 s, 2 s, 4 s … capped at 15 s. */
export function nextBackoff(previousMs: number): number {
  return Math.min(Math.max(previousMs, RECONNECT_MIN_MS / 2) * 2, RECONNECT_MAX_MS);
}

const listeners = new Set<LiveListener>();
let socket: WebSocket | null = null;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let backoff = RECONNECT_MIN_MS / 2;

function open(): void {
  if (socket || typeof WebSocket === 'undefined') return;
  const next = new WebSocket(liveUrl(window.location));
  socket = next;
  next.onopen = () => {
    backoff = RECONNECT_MIN_MS / 2;
  };
  next.onmessage = (message) => {
    const event = parseLiveMessage(message.data);
    if (event) for (const listener of [...listeners]) listener(event);
  };
  next.onclose = () => {
    if (socket === next) socket = null;
    if (listeners.size === 0) return;
    backoff = nextBackoff(backoff);
    retryTimer = setTimeout(open, backoff);
  };
  next.onerror = () => next.close();
}

/** Listen to pushed events until the returned function is called. */
export function subscribeLive(listener: LiveListener): () => void {
  listeners.add(listener);
  open();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      clearTimeout(retryTimer);
      const current = socket;
      socket = null;
      current?.close();
    }
  };
}

/**
 * A counter that goes up (debounced) whenever a pushed event of one of
 * `types` arrives — optionally only for `itemId`. Use it in a data key or an
 * effect dependency to refetch.
 */
export function useLiveVersion(
  types: readonly string[],
  itemId?: number,
  /** Polling fallback in ms (0 = push only). The WebSocket push may be
   * unavailable, so refetch on a timer too; one extra fetch is cheap. */
  pollMs = 5000,
): number {
  const [version, setVersion] = useState(0);
  const typesRef = useRef(types);
  typesRef.current = types;

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = subscribeLive((event) => {
      if (!typesRef.current.includes(event.type)) return;
      if (itemId !== undefined && event.itemId !== itemId) return;
      clearTimeout(timer);
      timer = setTimeout(() => setVersion((value) => value + 1), 250);
    });
    const poll =
      pollMs > 0 ? setInterval(() => setVersion((value) => value + 1), pollMs) : undefined;
    return () => {
      clearTimeout(timer);
      if (poll) clearInterval(poll);
      off();
    };
  }, [itemId, pollMs]);

  return version;
}
