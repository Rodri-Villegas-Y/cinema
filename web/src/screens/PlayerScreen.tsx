import Hls from 'hls.js';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, api } from '../lib/api';
import {
  choosePlayerMode,
  detectBrowserCapabilities,
  type PlaybackCapabilities,
} from '../lib/playback';
import { navigate } from '../lib/use-route';
import { LoadingNotice } from '../components/Status';

/** Shown for every stream/hls.js failure; the backend code adds detail. */
const PLAYBACK_FAILED = 'Playback failed.';

type PlayerStatus =
  | { state: 'starting' }
  | { state: 'ready' }
  | { state: 'error'; message: string };

/** Turn the backend's `{ error }` answer into a message a person can read. */
function streamError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 0) {
      return 'Playback failed — the Cinema backend is unreachable.';
    }
    return error.code
      ? `Playback failed (${error.code}).`
      : `Playback failed (HTTP ${error.status}).`;
  }
  return PLAYBACK_FAILED;
}

/** Native HLS is the fallback where hls.js cannot run (no MSE). */
function supportsNativeHls(): boolean {
  if (typeof document === 'undefined') return false;
  const probe = document.createElement('video');
  return probe.canPlayType('application/vnd.apple.mpegurl') !== '';
}

/**
 * Player screen (`/watch/:itemId`).
 *
 * Capabilities are detected once, the backend negotiates the stream for this
 * browser, and hls.js plays the same-origin proxy URL. The remote only
 * clicks: the big overlaid toggle and the Back button are the whole UI.
 */
export function PlayerScreen({ itemId }: { itemId: number }) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [capabilities] = useState<PlaybackCapabilities>(
    detectBrowserCapabilities,
  );
  const [status, setStatus] = useState<PlayerStatus>({ state: 'starting' });
  const [playing, setPlaying] = useState(false);

  const toggle = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      // An autoplay policy may refuse this; the big button is the fallback.
      void video.play().catch(() => undefined);
    } else {
      video.pause();
    }
  }, []);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    let alive = true;
    let hls: Hls | null = null;
    setStatus({ state: 'starting' });

    const mode = choosePlayerMode({
      hlsSupported: Hls.isSupported(),
      nativeHls: supportsNativeHls(),
    });
    if (mode === 'unsupported') {
      setStatus({
        state: 'error',
        message: 'Playback failed — this browser cannot play HLS.',
      });
      return;
    }

    // In-app navigation keeps the click's sticky activation, so this usually
    // starts right away; when the browser refuses, the big Play button is the
    // way in.
    const autoplay = () => void video.play().catch(() => undefined);

    api.startPlayback(itemId, capabilities).then(
      ({ streamUrl }) => {
        if (!alive) return;
        if (mode === 'native') {
          video.src = streamUrl;
          setStatus({ state: 'ready' });
          autoplay();
          return;
        }
        hls = new Hls({ enableWorker: true });
        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          if (!alive) return;
          setStatus({ state: 'ready' });
          autoplay();
        });
        hls.on(Hls.Events.ERROR, (_event, data) => {
          if (!alive || !data.fatal) return;
          setStatus({ state: 'error', message: PLAYBACK_FAILED });
        });
        hls.loadSource(streamUrl);
        hls.attachMedia(video);
      },
      (error: unknown) => {
        if (alive) setStatus({ state: 'error', message: streamError(error) });
      },
    );

    return () => {
      alive = false;
      hls?.destroy();
      if (mode === 'native') video.removeAttribute('src');
    };
  }, [itemId, capabilities]);

  // Progressive enhancement only: the TV remote sends no key events at all.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const tag = (event.target as HTMLElement | null)?.tagName ?? '';
      if (/^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(tag)) return;
      const video = videoRef.current;
      if (!video) return;
      if (event.key === ' ') {
        event.preventDefault();
        toggle();
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        const end = video.duration || 0;
        video.currentTime = Math.min(end, video.currentTime + 10);
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        video.currentTime = Math.max(0, video.currentTime - 10);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [toggle]);

  return (
    <div className="page player">
      <header className="pagehead">
        <h1 className="pagehead__title">Now playing</h1>
        <p className="pagehead__sub">
          Stream negotiated for this browser — click the button to play or
          pause.
        </p>
      </header>

      <div className="player__stage">
        <video
          ref={videoRef}
          className="player__video"
          playsInline
          preload="auto"
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => setPlaying(false)}
        />
        <button
          type="button"
          className="player__toggle"
          onClick={toggle}
          aria-label={playing ? 'Pause' : 'Play'}
          aria-pressed={playing}
        >
          <span className="player__glyph" aria-hidden="true">
            {playing ? '❚❚' : '▶'}
          </span>
          <span>{playing ? 'Pause' : 'Play'}</span>
        </button>
      </div>

      {status.state === 'starting' && <LoadingNotice label="Loading stream…" />}
      {status.state === 'error' && (
        <p className="notice notice--error" role="alert">
          {status.message}
        </p>
      )}

      <div className="player__actions">
        <button
          type="button"
          className="btn btn--ghost"
          onClick={() => navigate('/library')}
        >
          ‹ Back to library
        </button>
      </div>
    </div>
  );
}
