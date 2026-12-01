import Hls from 'hls.js';
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { ApiError, api } from '../lib/api';
import { LoadingNotice } from '../components/Status';
import {
  FullscreenExitIcon,
  FullscreenIcon,
  PauseIcon,
  PlayIcon,
  SkipBackIcon,
  SkipForwardIcon,
  VolumeOffIcon,
  VolumeOnIcon,
} from '../components/PlayerIcons';
import {
  CONTROLS_HIDE_AFTER_MS,
  controlsVisible,
} from '../lib/controls-visibility';
import {
  choosePlayerMode,
  detectBrowserCapabilities,
  type PlaybackCapabilities,
} from '../lib/playback';
import {
  barFractions,
  skipTime,
  timeAtPointer,
  type TimeRange,
} from '../lib/seek';
import { formatDuration, formatTime } from '../lib/time-format';
import { navigate } from '../lib/use-route';
import {
  audioStore,
  readAudioPrefs,
  saveAudioPrefs,
  setMuted,
  setVolume,
  type AudioPrefs,
} from '../lib/volume';

/** Shown for every stream/hls.js failure; the backend code adds detail. */
const PLAYBACK_FAILED = 'Playback failed.';

/** The remote has no play/pause key, so skipping is ±fixed steps. */
const SKIP_BACK_SECONDS = -10;
const SKIP_FORWARD_SECONDS = 30;

/** How often the idle rule re-evaluates while the video plays. */
const ACTIVITY_TICK_MS = 250;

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

/** Samsung/older WebKit expose prefixed fullscreen entry points. */
type WebkitStage = HTMLDivElement & {
  webkitRequestFullscreen?: () => Promise<void> | void;
};

type WebkitDocument = Document & {
  webkitFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
};

function fullscreenElement(): Element | null {
  const doc = document as WebkitDocument;
  return doc.fullscreenElement ?? doc.webkitFullscreenElement ?? null;
}

/** Pointer capture can throw when the pointer is already gone. */
function capturePointer(element: HTMLElement, pointerId: number): void {
  try {
    element.setPointerCapture(pointerId);
  } catch {
    // The drag still works without capture while the pointer stays inside.
  }
}

function releasePointer(element: HTMLElement, pointerId: number): void {
  try {
    if (element.hasPointerCapture(pointerId)) {
      element.releasePointerCapture(pointerId);
    }
  } catch {
    // Already released (pointercancel, capture lost with the pointer).
  }
}

/** Plain snapshot of the video's buffered ranges for the pure helpers. */
function readRanges(ranges: TimeRanges): TimeRange[] {
  const list: TimeRange[] = [];
  for (let index = 0; index < ranges.length; index += 1) {
    list.push({ start: ranges.start(index), end: ranges.end(index) });
  }
  return list;
}

/**
 * Player screen (`/watch/:itemId`).
 *
 * Capabilities are detected once, the backend negotiates the stream for this
 * browser, and hls.js plays the same-origin proxy URL.
 *
 * The remote is a *pointer* and sends no key events (see
 * docs/ARCHITECTURE.md), so every control is clickable and large: the overlay
 * fades out after a few seconds of stillness while playing and returns on any
 * pointer movement. Keyboard handling below is progressive enhancement only.
 */
export function PlayerScreen({ itemId }: { itemId: number }) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const trackRef = useRef<HTMLDivElement | null>(null);
  const volumeRef = useRef<HTMLDivElement | null>(null);
  const volumeDraggingRef = useRef(false);
  const lastActivityRef = useRef(0);

  const [capabilities] = useState<PlaybackCapabilities>(
    detectBrowserCapabilities,
  );
  const [status, setStatus] = useState<PlayerStatus>({ state: 'starting' });
  const [playing, setPlaying] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(Number.NaN);
  const [buffered, setBuffered] = useState<TimeRange[]>([]);
  const [dragTime, setDragTime] = useState<number | null>(null);
  const [audio, setAudio] = useState<AudioPrefs>(() =>
    readAudioPrefs(audioStore()),
  );
  const [fullscreen, setFullscreen] = useState(false);
  const [pointerOverControls, setPointerOverControls] = useState(false);
  const [lastActivityMs, setLastActivityMs] = useState(() => Date.now());
  const [nowMs, setNowMs] = useState(() => Date.now());

  const hasDuration = Number.isFinite(duration) && duration > 0;
  /** Playing *and* able to hide: paused, buffering and errors keep controls. */
  const hideable = playing && status.state === 'ready' && !waiting;
  const visible = controlsVisible({
    playing: hideable,
    lastActivityMs,
    nowMs,
    pointerOverControls,
    hideAfterMs: CONTROLS_HIDE_AFTER_MS,
  });

  /** Any pointer movement or click brings the overlay back. */
  const markActivity = useCallback(() => {
    const stamp = Date.now();
    // Pointer moves arrive at ~60 Hz; one timestamp per tick is enough.
    if (stamp - lastActivityRef.current < ACTIVITY_TICK_MS) return;
    lastActivityRef.current = stamp;
    setLastActivityMs(stamp);
    setNowMs(stamp);
  }, []);

  const toggle = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      // An autoplay policy may refuse this; the big button is the fallback.
      void video.play().catch(() => undefined);
    } else {
      video.pause();
    }
    markActivity();
  }, [markActivity]);

  const seekTo = useCallback(
    (seconds: number) => {
      const video = videoRef.current;
      if (!video) return;
      const end = Number.isFinite(video.duration) ? video.duration : seconds;
      const target = Math.min(Math.max(seconds, 0), Math.max(end, 0));
      video.currentTime = target;
      setCurrentTime(target);
      markActivity();
    },
    [markActivity],
  );

  const seekBy = useCallback(
    (deltaSeconds: number) => {
      const video = videoRef.current;
      if (!video) return;
      seekTo(skipTime(video.currentTime, deltaSeconds, video.duration));
    },
    [seekTo],
  );

  const toggleMute = useCallback(() => {
    setAudio((prefs) => setMuted(prefs, !prefs.muted));
    markActivity();
  }, [markActivity]);

  const toggleFullscreen = useCallback(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const doc = document as WebkitDocument;
    markActivity();

    if (fullscreenElement()) {
      const exit = doc.exitFullscreen
        ? doc.exitFullscreen.bind(doc)
        : doc.webkitExitFullscreen?.bind(doc);
      if (exit) void Promise.resolve(exit()).catch(() => undefined);
      return;
    }

    const request = stage.requestFullscreen
      ? stage.requestFullscreen.bind(stage)
      : (stage as WebkitStage).webkitRequestFullscreen?.bind(stage);
    // Unsupported (an older TV browser): the toggle simply does nothing.
    if (request) void Promise.resolve(request()).catch(() => undefined);
  }, [markActivity]);

  // --- video <-> state plumbing -----------------------------------------

  const syncDuration = useCallback(() => {
    const video = videoRef.current;
    if (video) setDuration(video.duration);
  }, []);

  const syncBuffered = useCallback(() => {
    const video = videoRef.current;
    if (video) setBuffered(readRanges(video.buffered));
  }, []);

  // --- stream startup (unchanged behaviour) ------------------------------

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

  // Re-evaluate the idle rule only while it can actually hide something.
  useEffect(() => {
    if (!hideable) return;
    const timer = window.setInterval(
      () => setNowMs(Date.now()),
      ACTIVITY_TICK_MS,
    );
    return () => window.clearInterval(timer);
  }, [hideable]);

  // Volume/mute live on the element and are remembered for the next session.
  useEffect(() => {
    const video = videoRef.current;
    if (video) {
      video.volume = audio.volume;
      video.muted = audio.muted;
    }
    saveAudioPrefs(audioStore(), audio);
  }, [audio]);

  // Keep the icon honest when fullscreen is left with the TV's own gesture.
  useEffect(() => {
    const sync = () => setFullscreen(fullscreenElement() === stageRef.current);
    sync();
    document.addEventListener('fullscreenchange', sync);
    document.addEventListener('webkitfullscreenchange', sync);
    return () => {
      document.removeEventListener('fullscreenchange', sync);
      document.removeEventListener('webkitfullscreenchange', sync);
    };
  }, []);

  // Progressive enhancement only: the TV remote sends no key events at all.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const tag = (event.target as HTMLElement | null)?.tagName ?? '';
      if (/^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(tag)) return;
      if (!videoRef.current) return;
      if (event.key === ' ') {
        event.preventDefault();
        toggle();
      } else if (event.key === 'ArrowRight') {
        event.preventDefault();
        seekBy(10);
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        seekBy(-10);
      } else if (event.key === 'f' || event.key === 'F') {
        event.preventDefault();
        toggleFullscreen();
      } else if (event.key === 'm' || event.key === 'M') {
        event.preventDefault();
        toggleMute();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [toggle, seekBy, toggleFullscreen, toggleMute]);

  // --- progress bar ------------------------------------------------------

  const timeFromPointer = useCallback(
    (clientX: number): number | null => {
      const track = trackRef.current;
      if (!track || !hasDuration) return null;
      const rect = track.getBoundingClientRect();
      return timeAtPointer({
        clientX,
        trackLeft: rect.left,
        trackWidth: rect.width,
        duration,
      });
    },
    [duration, hasDuration],
  );

  const onTrackPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    const target = timeFromPointer(event.clientX);
    if (target === null) return;
    capturePointer(event.currentTarget, event.pointerId);
    setDragTime(target);
    markActivity();
  };

  const onTrackPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (dragTime === null) return;
    const target = timeFromPointer(event.clientX);
    if (target !== null) setDragTime(target);
  };

  const onTrackPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    releasePointer(event.currentTarget, event.pointerId);
    if (dragTime === null) return;
    // Seek on release only: one request per drag, not one per pixel.
    const target = timeFromPointer(event.clientX) ?? dragTime;
    setDragTime(null);
    seekTo(target);
  };

  const onTrackPointerCancel = (event: ReactPointerEvent<HTMLDivElement>) => {
    releasePointer(event.currentTarget, event.pointerId);
    setDragTime(null);
  };

  // --- volume slider -----------------------------------------------------

  /** Same clamped pointer→value mapping as the seek bar, over 0..1. */
  const volumeFromPointer = useCallback((clientX: number): number | null => {
    const slider = volumeRef.current;
    if (!slider) return null;
    const rect = slider.getBoundingClientRect();
    return timeAtPointer({
      clientX,
      trackLeft: rect.left,
      trackWidth: rect.width,
      duration: 1,
    });
  }, []);

  const onVolumePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    const value = volumeFromPointer(event.clientX);
    if (value === null) return;
    volumeDraggingRef.current = true;
    capturePointer(event.currentTarget, event.pointerId);
    setAudio((prefs) => setVolume(prefs, value));
    markActivity();
  };

  const onVolumePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!volumeDraggingRef.current) return;
    const value = volumeFromPointer(event.clientX);
    if (value !== null) setAudio((prefs) => setVolume(prefs, value));
  };

  const onVolumePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    volumeDraggingRef.current = false;
    releasePointer(event.currentTarget, event.pointerId);
  };

  // --- render ------------------------------------------------------------

  const shownTime = dragTime ?? currentTime;
  const fractions = barFractions(shownTime, buffered, duration);
  const shownVolume = audio.muted ? 0 : audio.volume;
  const canPlay = status.state === 'ready';

  return (
    <div className="page player">
      <header className="pagehead">
        <h1 className="pagehead__title">Now playing</h1>
        <p className="pagehead__sub">
          Click the video to play or pause — move the pointer for the controls.
        </p>
      </header>

      <div
        ref={stageRef}
        className={`player__stage${visible ? '' : ' player__stage--idle'}${
          fullscreen ? ' player__stage--fullscreen' : ''
        }`}
        onPointerMove={markActivity}
        onPointerDown={markActivity}
      >
        <video
          ref={videoRef}
          className="player__video"
          playsInline
          preload="auto"
          onClick={toggle}
          onDoubleClick={toggleFullscreen}
          onPlay={() => {
            setPlaying(true);
            setWaiting(false);
          }}
          onPause={() => setPlaying(false)}
          onPlaying={() => {
            setPlaying(true);
            setWaiting(false);
          }}
          onWaiting={() => setWaiting(true)}
          onStalled={() => setWaiting(true)}
          onCanPlay={() => {
            syncDuration();
            setWaiting(false);
          }}
          onLoadedMetadata={() => {
            syncDuration();
            syncBuffered();
          }}
          onDurationChange={syncDuration}
          onProgress={syncBuffered}
          onTimeUpdate={() => {
            if (dragTime !== null) return;
            const video = videoRef.current;
            if (video) setCurrentTime(video.currentTime);
            syncBuffered();
          }}
          onSeeked={syncBuffered}
          onEnded={() => {
            setPlaying(false);
            setWaiting(false);
          }}
        />

        {(status.state === 'starting' ||
          (waiting && status.state === 'ready')) && (
          <div className="player__spinner" role="status" aria-label="Buffering">
            <span className="player__spinner-ring" aria-hidden="true" />
          </div>
        )}

        <div
          className={`player__overlay${
            visible ? '' : ' player__overlay--hidden'
          }`}
        >
          <div className="player__topbar">
            <button
              type="button"
              className="player__back"
              onClick={() => navigate('/library')}
            >
              ‹ Library
            </button>
          </div>

          {canPlay && !playing && (
            <button
              type="button"
              className="player__bigplay"
              onClick={toggle}
              aria-label="Play"
            >
              <PlayIcon />
            </button>
          )}

          <div
            className="player__controls"
            onPointerEnter={() => setPointerOverControls(true)}
            onPointerLeave={() => setPointerOverControls(false)}
          >
            <div
              ref={trackRef}
              className={`player__track${
                hasDuration ? '' : ' player__track--disabled'
              }`}
              role="slider"
              aria-label="Seek"
              aria-valuemin={0}
              aria-valuemax={Math.round(hasDuration ? duration : 0)}
              aria-valuenow={Math.round(shownTime)}
              aria-valuetext={`${formatTime(shownTime)} of ${formatDuration(
                duration,
              )}`}
              aria-disabled={!hasDuration}
              onPointerDown={onTrackPointerDown}
              onPointerMove={onTrackPointerMove}
              onPointerUp={onTrackPointerUp}
              onPointerCancel={onTrackPointerCancel}
            >
              <span
                className="player__track-buffer"
                style={{ width: `${fractions.buffered * 100}%` }}
                aria-hidden="true"
              />
              <span
                className="player__track-played"
                style={{ width: `${fractions.played * 100}%` }}
                aria-hidden="true"
              />
              <span
                className="player__track-handle"
                style={{ left: `${fractions.played * 100}%` }}
                aria-hidden="true"
              />
            </div>

            <div className="player__row">
              <button
                type="button"
                className="player__btn"
                onClick={() => seekBy(SKIP_BACK_SECONDS)}
                aria-label="Back 10 seconds"
              >
                <SkipBackIcon />
                <span className="player__btn-label">10 s</span>
              </button>

              <button
                type="button"
                className="player__btn player__btn--play"
                onClick={toggle}
                aria-label={playing ? 'Pause' : 'Play'}
                aria-pressed={playing}
              >
                {playing ? <PauseIcon /> : <PlayIcon />}
                <span className="player__btn-label">
                  {playing ? 'Pause' : 'Play'}
                </span>
              </button>

              <button
                type="button"
                className="player__btn"
                onClick={() => seekBy(SKIP_FORWARD_SECONDS)}
                aria-label="Forward 30 seconds"
              >
                <SkipForwardIcon />
                <span className="player__btn-label">30 s</span>
              </button>

              <span className="player__time">
                {formatTime(shownTime)}
                <span className="player__time-sep"> / </span>
                {formatDuration(duration)}
              </span>

              <div
                className="player__volume"
                onPointerEnter={() => setPointerOverControls(true)}
              >
                <button
                  type="button"
                  className="player__btn"
                  onClick={toggleMute}
                  aria-label={audio.muted ? 'Unmute' : 'Mute'}
                  aria-pressed={audio.muted}
                >
                  {audio.muted ? <VolumeOffIcon /> : <VolumeOnIcon />}
                </button>
                <div
                  ref={volumeRef}
                  className="player__slider"
                  role="slider"
                  aria-label="Volume"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={Math.round(shownVolume * 100)}
                  onPointerDown={onVolumePointerDown}
                  onPointerMove={onVolumePointerMove}
                  onPointerUp={onVolumePointerUp}
                  onPointerCancel={onVolumePointerUp}
                >
                  <span
                    className="player__slider-fill"
                    style={{ width: `${shownVolume * 100}%` }}
                    aria-hidden="true"
                  />
                </div>
              </div>

              {/* T10 puts the subtitles button in this slot (nothing yet). */}
              <div className="player__slot" aria-hidden="true" />

              <button
                type="button"
                className="player__btn"
                onClick={toggleFullscreen}
                aria-label={fullscreen ? 'Exit full screen' : 'Full screen'}
                aria-pressed={fullscreen}
              >
                {fullscreen ? <FullscreenExitIcon /> : <FullscreenIcon />}
              </button>
            </div>
          </div>
        </div>
      </div>

      {status.state === 'starting' && <LoadingNotice label="Loading stream…" />}
      {status.state === 'error' && (
        <p className="notice notice--error" role="alert">
          {status.message}
        </p>
      )}
    </div>
  );
}
