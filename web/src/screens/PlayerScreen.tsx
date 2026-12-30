import Hls, { PlaylistLevelType } from 'hls.js';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import { ApiError, api, type AudioTrack, type SubtitleTrack } from '../lib/api';
import { LoadingNotice } from '../components/Status';
import { debugDetails } from '../lib/player-debug';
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
import { AudioMenu } from '../components/AudioMenu';
import {
  audioTrackStore,
  nextAudioRequest,
  readAudioIndex,
  readAudioKey,
  resolveAudioIndex,
  saveAudioIndex,
  trackKey,
  type AudioRequest,
} from '../lib/audio-tracks';
import {
  CONTROLS_HIDE_AFTER_MS,
  controlsVisible,
} from '../lib/controls-visibility';
import { paintCues } from '../lib/cues';
import { playerBackHref, playerTitle } from '../lib/library';
import {
  choosePlayerMode,
  deliveryShift,
  detectBrowserCapabilities,
  fallbackResumePlaying,
  shouldFallbackToHls,
  type PlaybackCapabilities,
  type PlaybackDelivery,
  type PlayerMode,
} from '../lib/playback';
import {
  pictureRect,
  subtitleBottom,
  subtitleMaxWidth,
  type Size,
} from '../lib/picture-rect';
import {
  barFractions,
  skipTime,
  timeAtPointer,
  type TimeRange,
} from '../lib/seek';
import { formatDuration, formatTime } from '../lib/time-format';
import {
  chooseTrack,
  readSubtitleLanguage,
  saveSubtitleLanguage,
  shiftOffset,
  subtitleStore,
} from '../lib/subtitles';
import { createTimelineMap, shiftFromInitPts } from '../lib/timeline-map';
import { activeCuesAt, cueSignature, parseVtt, type Cue } from '../lib/vtt';
import { goBackFromPlayer } from '../lib/use-route';
import { usePhone } from '../lib/use-phone';
import { cueFontSize } from '../lib/subtitle-size';
import { SubtitleMenu } from '../components/SubtitleMenu';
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

/** No cues at all: a shared empty list keeps the state identity stable. */
const NO_CUES: readonly Cue[] = [];

type PlayerStatus =
  | { state: 'starting' }
  | { state: 'ready' }
  | { state: 'error'; message: string };

/** The audio track request in flight, tagged with the movie it belongs to. */
interface AudioChoice extends AudioRequest {
  itemId: number;
}

/** The choice remembered for a movie; both `null` when there is none. */
function rememberedAudio(itemId: number): AudioChoice {
  return {
    itemId,
    index: readAudioIndex(audioTrackStore(), itemId),
    key: readAudioKey(audioTrackStore(), itemId),
  };
}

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

/** Best-effort landscape lock for fullscreen on a phone; never throws. */
async function lockLandscape(): Promise<void> {
  const orientation = screen.orientation as
    | (ScreenOrientation & { lock?: (type: string) => Promise<void> })
    | undefined;
  try {
    await orientation?.lock?.('landscape');
  } catch {
    // Not fullscreen-capable, or unsupported: the player just stays as is.
  }
}

/** Computed 1rem in CSS px (20 on the TV, 16-17 on a phone). */
function rootFontPx(): number {
  if (typeof document === 'undefined') return 16;
  return parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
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
  const controlsRef = useRef<HTMLDivElement | null>(null);
  const cuesBoxRef = useRef<HTMLDivElement | null>(null);
  /**
   * hls.js re-bases the media timeline after a seek (it sets
   * `timestampOffset = -initPTS / timescale`), so `currentTime` is the file's
   * time minus that shift. This map answers the shift per buffered range (L32).
   * It stays empty for a direct stream, whose timeline IS the file's (T9d).
   */
  const timelineRef = useRef(createTimelineMap());
  /** The shift hls.js is applying to the fragments it appends right now. */
  const currentShiftRef = useRef(0);
  /** `direct` or `hls`, as the backend negotiated it (T9d). */
  const deliveryRef = useRef<PlaybackDelivery | null>(null);
  /** The parsed cues of the selected track, in the subtitle file's time. */
  const parsedCuesRef = useRef<readonly Cue[]>(NO_CUES);
  /** What the overlay shows now, so an unchanged frame costs nothing. */
  const paintedSignatureRef = useRef<string | null>(null);
  const volumeDraggingRef = useRef(false);
  const lastActivityRef = useRef(0);
  /** The track the element plays now, readable from effect closures (S2). */
  const selectedAudioRef = useRef<number | null>(null);
  /** Position to restore after an audio switch, captured before the swap. */
  const resumeRef = useRef<{ time: number; playing: boolean } | null>(null);
  /** User explicitly paused; a failed initial autoplay must not override it. */
  const pausedByUserRef = useRef(false);
  /** One automatic fallback per choice: a stale index must not loop. */
  const audioRevertedRef = useRef(false);
  /** One look for the track by identity after its index was refused. */
  const audioRecoveredRef = useRef(false);
  /** Identity of `selectedAudioRef`, whose index may move meanwhile. */
  const selectedAudioKeyRef = useRef<string | null>(null);

  const [capabilities] = useState<PlaybackCapabilities>(
    detectBrowserCapabilities,
  );
  const [status, setStatus] = useState<PlayerStatus>({ state: 'starting' });
  const [debug, setDebug] = useState('Waiting for playback');
  const debugEnabled = new URLSearchParams(window.location.search).get('debug') === '1';
  /** Movie whose direct stream was rejected; one HLS fallback, never a loop. */
  const [hlsFallbackFor, setHlsFallbackFor] = useState<number | null>(null);
  const hlsFallback = hlsFallbackFor === itemId;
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
  const phone = usePhone();
  const tapRevealRef = useRef(false);
  const [pointerOverControls, setPointerOverControls] = useState(false);
  const [lastActivityMs, setLastActivityMs] = useState(() => Date.now());
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Geometry for the cue overlay: the stage box, the video's own pixel size
  // and the height of the control bar (T10d).
  const [stageSize, setStageSize] = useState<Size>({ width: 0, height: 0 });
  // 1rem changes only at a breakpoint, i.e. when the stage is resized: no
  // forced style read on every render.
  const rootPx = useMemo(rootFontPx, [phone, stageSize.width]);
  const [videoSize, setVideoSize] = useState<Size>({ width: 0, height: 0 });
  const [controlsHeight, setControlsHeight] = useState(0);

  // Subtitles (T10): the track list comes from the backend, the choice is
  // local and remembered, and the offset lives on the server.
  const [subtitles, setSubtitles] = useState<SubtitleTrack[]>([]);
  const [subtitlesLoaded, setSubtitlesLoaded] = useState(false);
  const [subtitleTrackId, setSubtitleTrackId] = useState<number | null>(null);
  const [subtitleMenuOpen, setSubtitleMenuOpen] = useState(false);
  const [offsetBusy, setOffsetBusy] = useState(false);

  // Audio tracks (S2): Jellyfin lists them, the pick is a renegotiation and
  // the choice is remembered per movie. The audio choice is tagged with the
  // movie it was made for, so opening another one never reuses it.
  const [audioTracks, setAudioTracks] = useState<AudioTrack[]>([]);
  const [selectedAudioIndex, setSelectedAudioIndex] = useState<number | null>(
    null,
  );
  const [audioChoice, setAudioChoice] = useState<AudioChoice>(() =>
    rememberedAudio(itemId),
  );
  const [audioMenuOpen, setAudioMenuOpen] = useState(false);
  const [audioSwitching, setAudioSwitching] = useState(false);
  const [audioError, setAudioError] = useState<string | null>(null);

  /** What the next negotiation asks for: `null` = the file's own default. */
  const {
    index: requestedAudioIndex,
    key: requestedAudioKey,
    corrections: audioCorrections,
  } = audioChoice.itemId === itemId ? audioChoice : rememberedAudio(itemId);
  const chooseAudio = useCallback(
    (request: AudioRequest) => setAudioChoice({ itemId, ...request }),
    [itemId],
  );

  const hasDuration = Number.isFinite(duration) && duration > 0;
  /** Playing *and* able to hide: paused, buffering and errors keep controls. */
  const hideable = playing && status.state === 'ready' && !waiting;
  const visible = controlsVisible({
    playing: hideable,
    lastActivityMs,
    nowMs,
    pointerOverControls:
      pointerOverControls || subtitleMenuOpen || audioMenuOpen,
    hideAfterMs: CONTROLS_HIDE_AFTER_MS,
  });

  const selectedTrack =
    subtitles.find((track) => track.id === subtitleTrackId) ?? null;

  // The cues are fetched by us (no HTTP cache, L31) and parsed here instead of
  // being handed to a `<track>`: the browser's cue timing follows the media
  // timeline, which hls.js re-bases after a seek, so we choose the cue for the
  // file time ourselves (L32).
  const [parsedCues, setParsedCues] = useState<readonly Cue[]>(NO_CUES);
  const selectedTrackId = selectedTrack?.id ?? null;
  const selectedOffsetMs = selectedTrack?.offsetMs ?? 0;
  useEffect(() => {
    parsedCuesRef.current = NO_CUES;
    setParsedCues(NO_CUES);
    if (selectedTrackId === null) return undefined;
    let cancelled = false;
    api.fetchSubtitleVtt(itemId, selectedTrackId, selectedOffsetMs).then(
      (text) => {
        if (cancelled) return;
        const cues = parseVtt(text);
        parsedCuesRef.current = cues;
        setParsedCues(cues);
      },
      () => {
        // No cues this time; the menu still works and a retry is one click.
      },
    );
    return () => {
      cancelled = true;
    };
  }, [itemId, selectedTrackId, selectedOffsetMs]);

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
      pausedByUserRef.current = false;
      // An autoplay policy may refuse this; the big button is the fallback.
      void video.play().catch(() => undefined);
    } else {
      pausedByUserRef.current = true;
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
    if (request) {
      void Promise.resolve(request())
        .then(() => {
          // A phone watching a film wants it landscape; best effort (no iOS).
          if (phone) void lockLandscape();
        })
        .catch(() => undefined);
    }
  }, [markActivity, phone]);

  // --- video <-> state plumbing -----------------------------------------

  const syncDuration = useCallback(() => {
    const video = videoRef.current;
    if (video) setDuration(video.duration);
  }, []);

  const syncBuffered = useCallback(() => {
    const video = videoRef.current;
    if (video) setBuffered(readRanges(video.buffered));
  }, []);

  /**
   * Paint the cues that belong to the current frame.
   *
   * A direct stream is the original file, so the media time already is the
   * file's time (shift 0 by definition, T9d). For HLS, `currentTime` lives on
   * hls.js' media timeline and the cues are written in the file's time: adding
   * the shift of the fragment under the playhead keeps them together after a
   * seek (0 while playing from the start).
   */
  const paintSubtitleCues = useCallback(() => {
    const video = videoRef.current;
    const box = cuesBoxRef.current;
    if (!video || !box) return;
    const mediaTime = video.currentTime;
    const forcedShift = deliveryShift(deliveryRef.current ?? 'hls');
    const shift = forcedShift ?? timelineRef.current.shiftAt(mediaTime);
    const fileTime = mediaTime + shift;
    const active = activeCuesAt(parsedCuesRef.current, fileTime);
    const signature = cueSignature(active);
    if (signature === paintedSignatureRef.current) return;
    paintedSignatureRef.current = signature;
    paintCues(box, active);
  }, []);

  /**
   * Nothing is ever painted by the browser: every text track hls.js or the
   * element itself may expose is `disabled`, so a second subtitle can never
   * appear over the picture (L26). Our own overlay draws the cues.
   */
  const disableTextTracks = useCallback(() => {
    const video = videoRef.current;
    if (!video) return;
    const list = video.textTracks;
    for (let index = 0; index < list.length; index += 1) {
      if (list[index].mode !== 'disabled') list[index].mode = 'disabled';
    }
  }, []);

  // --- stream startup ---------------------------------------------------

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    let alive = true;
    let hls: Hls | null = null;
    /** How the element ended up being fed, so cleanup knows what to undo. */
    let mode: PlayerMode = 'unsupported';
    let onMediaError: (() => void) | null = null;
    let onLoadedMetadata: (() => void) | null = null;
    // A new stream starts with no shift of its own: hls.js reports the first
    // one with INIT_PTS_FOUND (native HLS and direct play keep 0).
    timelineRef.current.clear();
    currentShiftRef.current = 0;
    deliveryRef.current = null;
    setStatus({ state: 'starting' });

    // An audio switch (S2) is a new negotiation with a new source: the picture
    // has to come back exactly where it was, so the moment is captured before
    // the swap and restored once the new source has metadata.
    const resume = resumeRef.current;
    resumeRef.current = null;
    if (!resume) pausedByUserRef.current = false;

    // In-app navigation keeps the click's sticky activation, so this usually
    // starts right away; when the browser refuses, the big Play button is the
    // way in.
    const autoplay = () => void video.play().catch(() => undefined);

    /**
     * Resume the position (and the play state) an audio switch interrupted.
     * `currentTime` cannot be set before metadata, so every feeding mode calls
     * this from its own ready moment. The seek it causes repaints the cues.
     */
    const restorePosition = () => {
      if (!resume) return;
      const end = video.duration;
      const target =
        Number.isFinite(end) && end > 0
          ? Math.min(resume.time, Math.max(end - 0.25, 0))
          : Math.max(resume.time, 0);
      try {
        video.currentTime = target;
      } catch {
        // The element refused the seek; playback still starts from the top.
      }
      setCurrentTime(target);
      if (resume.playing) autoplay();
    };

    const forceHls =
      hlsFallback ||
      (debugEnabled && new URLSearchParams(window.location.search).get('hls') === '1');
    api.startPlayback(itemId, capabilities, requestedAudioIndex, forceHls).then(
      (stream) => {
        if (!alive) return;
        // The negotiation always answers the whole track list, so the menu is
        // right after a switch too. A remembered index the file no longer has
        // resolves to the default here (S2).
        const tracks = stream.audioTracks ?? [];
        const playing = resolveAudioIndex(tracks, stream.selectedAudioIndex);
        // A new or removed subtitle file shifts Jellyfin's indexes, so the
        // number asked for may be another track now: follow the track itself.
        const next = nextAudioRequest(tracks, playing, {
          index: requestedAudioIndex,
          key: requestedAudioKey,
          corrections: audioCorrections,
        });
        if (next) {
          resumeRef.current = resume;
          chooseAudio(next);
          return;
        }
        setAudioTracks(tracks);
        setSelectedAudioIndex(playing);
        setAudioSwitching(false);
        selectedAudioRef.current = playing;
        const track = tracks.find((entry) => entry.index === playing);
        const playingKey = track ? trackKey(track) : null;
        selectedAudioKeyRef.current = playingKey;
        // A track the user picked is remembered once the backend accepted it;
        // the default negotiation is not a choice, so a later release of the
        // film is never pinned to an index nobody chose.
        const chosen =
          requestedAudioKey === null
            ? requestedAudioIndex !== null
            : playingKey === requestedAudioKey;
        if (chosen && playingKey !== null) {
          saveAudioIndex(audioTrackStore(), itemId, playing, playingKey);
        } else if (
          requestedAudioKey !== null &&
          !tracks.some((entry) => trackKey(entry) === requestedAudioKey)
        ) {
          // The file no longer has the chosen track: this is the default.
          saveAudioIndex(audioTrackStore(), itemId, null);
        }

        mode = choosePlayerMode({
          delivery: stream.delivery,
          hlsSupported: Hls.isSupported(),
          nativeHls: supportsNativeHls(),
        });
        deliveryRef.current = stream.delivery;
        setDebug(debugDetails('negotiated', mode, stream.delivery));
        if (debugEnabled && mode === 'direct') {
          // Request only one byte; never display the URL or response body.
          void fetch(stream.streamUrl, { headers: { Range: 'bytes=0-0' } })
            .then((response) => {
              void response.body?.cancel();
              if (alive) setDebug((previous) => `${previous}; probeHTTP=${response.status}`);
            })
            .catch(() => {
              if (alive) setDebug((previous) => `${previous}; probeHTTP=network_error`);
            });
        }

        // Direct play (T9d): the original file, so `currentTime` is the file's
        // own time and subtitles need no shift at all. hls.js is not involved.
        if (mode === 'direct') {
          onMediaError = () => {
            if (!alive) return;
            setDebug((previous) => `${debugDetails('media', mode, undefined, undefined, undefined, video.error?.code)}; ${previous}`);
            if (shouldFallbackToHls({ delivery: stream.delivery, fallbackUsed: hlsFallback })) {
              // The TV refused the original file: renegotiate once over HLS,
              // keeping the moment (same mechanism as an audio switch, S2).
              resumeRef.current = {
                time: video.currentTime,
                playing: fallbackResumePlaying({
                  priorPlaying: resume ? resume.playing : null,
                  pausedByUser: pausedByUserRef.current,
                  ended: video.ended,
                }),
              };
              setDebug((previous) => `${debugDetails('fallback', 'hls')}; ${previous}`);
              setHlsFallbackFor(itemId);
              return;
            }
            setStatus({ state: 'error', message: PLAYBACK_FAILED });
          };
          video.addEventListener('error', onMediaError);
          if (resume) {
            onLoadedMetadata = restorePosition;
            video.addEventListener('loadedmetadata', onLoadedMetadata, {
              once: true,
            });
          }
          video.src = stream.streamUrl;
          setStatus({ state: 'ready' });
          if (!resume) autoplay();
          return;
        }

        if (mode === 'unsupported') {
          setStatus({
            state: 'error',
            message: 'Playback failed — this browser cannot play HLS.',
          });
          return;
        }

        if (mode === 'native') {
          onMediaError = () => {
            if (alive) setDebug(debugDetails('media', mode, undefined, undefined, undefined, video.error?.code));
          };
          video.addEventListener('error', onMediaError);
          if (resume) {
            onLoadedMetadata = restorePosition;
            video.addEventListener('loadedmetadata', onLoadedMetadata, {
              once: true,
            });
          }
          video.src = stream.streamUrl;
          setStatus({ state: 'ready' });
          if (!resume) autoplay();
          return;
        }

        hls = new Hls({ enableWorker: true });
        // We paint cues ourselves: hls.js can create text tracks of its own and
        // must never select one of them to be rendered natively.
        hls.subtitleDisplay = false;
        // The shift hls.js is about to apply: `timestampOffset` is the same
        // number negated, so file time = media time + this (L32).
        hls.on(Hls.Events.INIT_PTS_FOUND, (_event, data) => {
          if (!alive || data.id !== PlaylistLevelType.MAIN) return;
          currentShiftRef.current = shiftFromInitPts(
            data.initPTS,
            data.timescale,
          );
          paintSubtitleCues();
        });
        // Remember which stretch of the media timeline carries which shift, so
        // a fragment appended before a re-base keeps its own (L32).
        hls.on(Hls.Events.FRAG_BUFFERED, (_event, data) => {
          if (!alive || data.id !== PlaylistLevelType.MAIN) return;
          const { frag } = data;
          // startPTS/endPTS are already on the media timeline: hls.js has
          // subtracted the init PTS from the file's own timestamps.
          timelineRef.current.record({
            start: frag.startPTS ?? frag.start,
            end: frag.endPTS ?? frag.start + frag.duration,
            shift: currentShiftRef.current,
          });
          paintSubtitleCues();
        });
        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          if (!alive) return;
          disableTextTracks();
          setStatus({ state: 'ready' });
          if (resume) restorePosition();
          else autoplay();
        });
        hls.on(Hls.Events.ERROR, (_event, data) => {
          if (!alive || !data.fatal) return;
          setDebug(debugDetails('hls', mode, data.type, data.details, data.response?.code, video.error?.code));
          setStatus({ state: 'error', message: PLAYBACK_FAILED });
        });
        hls.loadSource(stream.streamUrl);
        hls.attachMedia(video);
      },
      (error: unknown) => {
        if (!alive) return;
        // A chosen track the file does not have — a remembered index from an
        // older version of the file, or a Jellyfin answer that changed: fall
        // back to what was playing (else the default) instead of dying. The
        // previous stream is gone by then, so the fallback is negotiated too.
        const playing = selectedAudioRef.current;
        const refused = error instanceof ApiError && error.status === 400;
        if (
          refused &&
          requestedAudioIndex !== null &&
          requestedAudioKey !== null &&
          !audioRecoveredRef.current
        ) {
          // The index is gone, maybe not the track: the default negotiation
          // lists the tracks, and `nextAudioRequest` finds it there.
          audioRecoveredRef.current = true;
          resumeRef.current = resume;
          chooseAudio({ index: null, key: requestedAudioKey });
          return;
        }
        if (
          requestedAudioIndex !== null &&
          requestedAudioIndex !== playing &&
          !audioRevertedRef.current
        ) {
          audioRevertedRef.current = true;
          resumeRef.current = resume;
          setAudioSwitching(false);
          if (playing !== null) {
            setAudioError(streamError(error));
          } else if (refused) {
            // A remembered index the file no longer has: forget it, so the
            // next play starts on the default without another failed attempt.
            // Any other failure may pass, so the choice is kept.
            saveAudioIndex(audioTrackStore(), itemId, null);
          }
          chooseAudio({ index: playing, key: selectedAudioKeyRef.current });
          return;
        }
        setAudioSwitching(false);
        setDebug(debugDetails('negotiation', mode, error instanceof ApiError ? error.code ?? undefined : undefined, undefined, error instanceof ApiError ? error.status : undefined));
        setStatus({ state: 'error', message: streamError(error) });
      },
    );

    return () => {
      alive = false;
      hls?.destroy();
      if (onMediaError) video.removeEventListener('error', onMediaError);
      if (onLoadedMetadata) {
        video.removeEventListener('loadedmetadata', onLoadedMetadata);
      }
      // Direct and native HLS both live on the element's own `src`.
      if (mode !== 'hls.js') video.removeAttribute('src');
    };
  }, [
    itemId,
    capabilities,
    disableTextTracks,
    paintSubtitleCues,
    requestedAudioIndex,
    requestedAudioKey,
    audioCorrections,
    chooseAudio,
    hlsFallback,
  ]);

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

  // --- navigation -------------------------------------------------------

  /**
   * S18: Back returns to the detail page of the movie being played. The player
   * only holds the library item id and the item is where that id and the TMDB
   * id meet, so the library list is read once per item. A failed lookup keeps
   * `null` (unknown): Back then returns to the detail it came from, else
   * Library. It never touches playback.
   */
  const [backHref, setBackHref] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  useEffect(() => {
    let alive = true;
    api.libraryItems().then(
      ({ items }) => {
        if (!alive) return;
        setBackHref(playerBackHref(items, itemId));
        setTitle(playerTitle(items, itemId));
      },
      () => {
        // Stays `null`: Back still returns to the detail it came from, else Library.
      },
    );
    return () => {
      alive = false;
    };
  }, [itemId]);

  // --- subtitles ---------------------------------------------------------

  // One fetch per item: an item without tracks (or an older backend) keeps the
  // disabled button, it never blocks playback.
  useEffect(() => {
    let alive = true;
    api.listSubtitles(itemId).then(
      ({ tracks }) => {
        if (!alive) return;
        setSubtitles(tracks);
        setSubtitlesLoaded(true);
        const picked = chooseTrack(
          tracks,
          readSubtitleLanguage(subtitleStore()),
        );
        setSubtitleTrackId(picked ? picked.id : null);
      },
      () => {
        if (!alive) return;
        setSubtitles([]);
        setSubtitlesLoaded(true);
      },
    );
    return () => {
      alive = false;
    };
  }, [itemId]);

  // Remember the language — but only once the list has landed, otherwise the
  // first render would erase the previous session's choice.
  useEffect(() => {
    if (!subtitlesLoaded) return;
    const track = subtitles.find((entry) => entry.id === subtitleTrackId);
    saveSubtitleLanguage(subtitleStore(), track ? track.language : null);
  }, [subtitles, subtitleTrackId, subtitlesLoaded]);

  /**
   * Every text track the element or hls.js exposes is `disabled`: nothing is
   * ever painted natively, and `showing` would add a second subtitle over the
   * picture (L26). hls.js can add tracks after the media attached, so the list
   * events are watched too.
   */
  useEffect(() => {
    disableTextTracks();
    const video = videoRef.current;
    if (!video) return undefined;
    const list = video.textTracks;
    const onChange = () => disableTextTracks();
    list.addEventListener('addtrack', onChange);
    list.addEventListener('change', onChange);
    return () => {
      list.removeEventListener('addtrack', onChange);
      list.removeEventListener('change', onChange);
    };
  }, [disableTextTracks, status.state]);

  /**
   * The paint loop: an animation frame while playing (60 Hz matches the
   * picture), `timeupdate` where a TV browser has no rAF, and the moments a
   * frame alone would miss — a seek, a pause, the stream becoming ready.
   */
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return undefined;

    const paint = () => paintSubtitleCues();
    video.addEventListener('seeked', paint);
    video.addEventListener('pause', paint);
    video.addEventListener('play', paint);

    if (typeof requestAnimationFrame !== 'function') {
      video.addEventListener('timeupdate', paint);
      return () => {
        video.removeEventListener('seeked', paint);
        video.removeEventListener('pause', paint);
        video.removeEventListener('play', paint);
        video.removeEventListener('timeupdate', paint);
      };
    }

    let frame = 0;
    const tick = () => {
      paintSubtitleCues();
      frame = video.paused || video.ended ? 0 : requestAnimationFrame(tick);
    };
    const start = () => {
      if (frame === 0 && !video.paused && !video.ended) {
        frame = requestAnimationFrame(tick);
      }
    };
    video.addEventListener('playing', start);
    start();

    return () => {
      if (frame !== 0) cancelAnimationFrame(frame);
      video.removeEventListener('seeked', paint);
      video.removeEventListener('pause', paint);
      video.removeEventListener('play', paint);
      video.removeEventListener('playing', start);
    };
  }, [paintSubtitleCues, status.state]);

  // A new fetch (offset, Reset, another track) repaints at once, even paused;
  // a re-created overlay box starts empty.
  useEffect(() => {
    paintedSignatureRef.current = null;
    paintSubtitleCues();
  }, [paintSubtitleCues, parsedCues, selectedTrackId]);

  /**
   * Debug aid (L32, T9d): what the player thinks the timing is right now, so a
   * real browser can be checked without a remote debugger. Harmless and tiny.
   */
  useEffect(() => {
    const debug = () => {
      const video = videoRef.current;
      if (!video) return null;
      const currentTime = video.currentTime;
      const delivery = deliveryRef.current ?? 'hls';
      // A direct stream is the file itself, so the shift is always 0 there.
      const shift =
        deliveryShift(delivery) ?? timelineRef.current.shiftAt(currentTime);
      const fileTime = currentTime + shift;
      return {
        delivery,
        currentTime,
        shift,
        fileTime,
        activeCues: activeCuesAt(parsedCuesRef.current, fileTime).map(
          (cue) => cue.text,
        ),
      };
    };
    window.__cinemaSubtitleDebug = debug;
    return () => {
      if (window.__cinemaSubtitleDebug === debug) {
        delete window.__cinemaSubtitleDebug;
      }
    };
  }, []);

  // Stage box and control bar height, measured: percentages of the element
  // cannot know where the picture is, and the control bar grows on a narrow
  // window. Tizen's Chromium has ResizeObserver; the resize listener keeps
  // older browsers working.
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return undefined;
    const controls = controlsRef.current;

    const measure = () => {
      const box = stage.getBoundingClientRect();
      setStageSize((previous) =>
        previous.width === box.width && previous.height === box.height
          ? previous
          : { width: box.width, height: box.height },
      );
      if (!controls) return;
      const height = controls.getBoundingClientRect().height;
      setControlsHeight((previous) =>
        previous === height ? previous : height,
      );
    };
    measure();

    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    if (controls) observer.observe(controls);
    return () => observer.disconnect();
  }, []);

  // The video's own pixel size: it arrives with `loadedmetadata`, changes with
  // a resolution switch (`resize`) and can change again in fullscreen.
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return undefined;

    const sync = () =>
      setVideoSize((previous) =>
        previous.width === video.videoWidth &&
        previous.height === video.videoHeight
          ? previous
          : { width: video.videoWidth, height: video.videoHeight },
      );
    sync();
    video.addEventListener('loadedmetadata', sync);
    video.addEventListener('resize', sync);
    document.addEventListener('fullscreenchange', sync);
    document.addEventListener('webkitfullscreenchange', sync);
    return () => {
      video.removeEventListener('loadedmetadata', sync);
      video.removeEventListener('resize', sync);
      document.removeEventListener('fullscreenchange', sync);
      document.removeEventListener('webkitfullscreenchange', sync);
    };
  }, []);

  const selectSubtitle = useCallback(
    (trackId: number | null) => {
      setSubtitleTrackId(trackId);
      setSubtitleMenuOpen(false);
      markActivity();
    },
    [markActivity],
  );

  /**
   * S2: switching audio is a new negotiation with the movie's position kept.
   * The source is swapped by the stream effect; this only records the moment
   * to come back to, so the pause state and the seek bar survive the switch.
   */
  const selectAudioTrack = useCallback(
    (index: number) => {
      setAudioMenuOpen(false);
      markActivity();
      const video = videoRef.current;
      if (!video || index === selectedAudioRef.current) return;
      audioRevertedRef.current = false;
      audioRecoveredRef.current = false;
      setAudioError(null);
      setAudioSwitching(true);
      resumeRef.current = {
        time: video.currentTime,
        playing: !video.paused && !video.ended,
      };
      const track = audioTracks.find((entry) => entry.index === index);
      chooseAudio({ index, key: track ? trackKey(track) : null });
    },
    [audioTracks, chooseAudio, markActivity],
  );

  /**
   * The offset is stored on the backend, which applies it when serving the
   * file; the changed `?v=` then makes the browser reload the cues.
   */
  const shiftSubtitleOffset = useCallback(
    (deltaMs: number) => {
      if (!selectedTrack || offsetBusy) return;
      const next = shiftOffset(selectedTrack.offsetMs, deltaMs);
      if (next === selectedTrack.offsetMs) return;
      const trackId = selectedTrack.id;
      setOffsetBusy(true);
      markActivity();
      api.setSubtitleOffset(itemId, trackId, next).then(
        (stored) => {
          setOffsetBusy(false);
          setSubtitles((list) =>
            list.map((entry) =>
              entry.id === trackId
                ? { ...entry, offsetMs: stored.offsetMs }
                : entry,
            ),
          );
        },
        () => setOffsetBusy(false),
      );
    },
    [itemId, markActivity, offsetBusy, selectedTrack],
  );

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
  // How tall the Audio/Subtitles panel may be: the stage is `overflow: hidden`
  // and the panel sits on top of the control bar.
  const controlsStyle = (
    stageSize.height > 0
      ? { '--player-panel-max': `${stageSize.height - controlsHeight}px` }
      : undefined
  ) as CSSProperties | undefined;

  // Where the picture really is inside the stage, and so where the cue box
  // goes: on the picture for a letterboxed film, never in the bar under it.
  const picture = pictureRect(stageSize, videoSize);
  const cueStyle = {
    bottom: `${subtitleBottom(stageSize, picture, {
      controlsVisible: visible,
      controlsHeight,
    })}px`,
    maxWidth: `${subtitleMaxWidth(picture)}px`,
    // Phone mode drops the TV floor so the type keeps the picture proportion.
    fontSize: `${cueFontSize(picture.height, rootPx, phone)}px`,
  } as CSSProperties;

  return (
    <div className="page player">
      {/* Back sits above the player as a regular, themed button. */}
      <div className="player__bar">
        <button
          type="button"
          className="btn btn--ghost"
          onClick={() => goBackFromPlayer(backHref)}
        >
          ‹ Back
        </button>
      </div>

      <div
        ref={stageRef}
        className={`player__stage${visible ? '' : ' player__stage--idle'}${
          fullscreen ? ' player__stage--fullscreen' : ''
        }`}
        onPointerMove={markActivity}
        onPointerDown={(event) => {
          // A tap on a hidden overlay only brings it back; it must not also
          // play or pause (the click that follows reads this flag).
          tapRevealRef.current = phone && event.pointerType === 'touch' && !visible;
          markActivity();
        }}
      >
        <video
          ref={videoRef}
          className="player__video"
          playsInline
          preload="auto"
          onClick={() => {
            if (tapRevealRef.current) {
              tapRevealRef.current = false;
              return;
            }
            toggle();
          }}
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
          (waiting && status.state === 'ready') ||
          audioSwitching) && (
          <div
            className="player__spinner"
            role="status"
            aria-label={audioSwitching ? 'Switching audio' : 'Buffering'}
          >
            <span className="player__spinner-ring" aria-hidden="true" />
            {audioSwitching && (
              <span className="player__spinner-label">Switching audio…</span>
            )}
          </div>
        )}

        {/* Cues are ours (T10d): drawn from the VTT we parsed (T10f). */}
        {selectedTrack && (
          <div ref={cuesBoxRef} className="player__cues" style={cueStyle} />
        )}

        <div
          className={`player__overlay${
            visible ? '' : ' player__overlay--hidden'
          }`}
        >
          <div className="player__topbar">
            {/* Only shown on a phone on its side, where the stage covers the
                page; in fullscreen the exit button brings the Back above. */}
            <button
              type="button"
              className="player__back"
              onClick={() => goBackFromPlayer(backHref)}
            >
              ‹ Back
            </button>
            {title && <h1 className="player__title">{title}</h1>}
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
            ref={controlsRef}
            className="player__controls"
            style={controlsStyle}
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

              {/* Subtitles: the CC button and its panel (T10). */}
              <SubtitleMenu
                tracks={subtitles}
                selectedTrackId={subtitleTrackId}
                open={subtitleMenuOpen}
                offsetBusy={offsetBusy}
                onToggle={() => {
                  setSubtitleMenuOpen((open) => !open);
                  setAudioMenuOpen(false);
                  markActivity();
                }}
                onSelect={selectSubtitle}
                onShiftOffset={shiftSubtitleOffset}
              />

              {/* Audio track: only for a multi-audio file (S2). */}
              <AudioMenu
                tracks={audioTracks}
                selectedIndex={selectedAudioIndex}
                open={audioMenuOpen}
                switching={audioSwitching}
                onToggle={() => {
                  setAudioMenuOpen((open) => !open);
                  setSubtitleMenuOpen(false);
                  markActivity();
                }}
                onSelect={selectAudioTrack}
              />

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

      {debugEnabled && <div className="notice" role="status">Playback debug:{debug.split('; ').map((line, index) => <div key={index}>{line}</div>)}</div>}
      {status.state === 'starting' && <LoadingNotice label="Loading stream…" />}
      {status.state === 'error' && (
        <p className="notice notice--error" role="alert">
          {status.message}
        </p>
      )}
      {audioError !== null && (
        // An audio switch that failed back to the previous track: the film
        // keeps playing, so this is a notice and not a dead end (S2).
        <p className="notice notice--error" role="alert">
          {audioError}
        </p>
      )}
    </div>
  );
}
