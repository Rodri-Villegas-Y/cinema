"""Cinema subtitle worker.

Polls the backend's internal HTTP API for subtitle jobs (contract L22),
reports stage progress and posts results. Stages: `sidecar` (subtitle files
that already sit next to the video) and `opensubtitles` (hash-first search,
quota-aware downloads), with T12 sync/validation on top (score every candidate
against the film's speech; fix the bad ones with alass/ffsubsync). T13
translation and T14 Whisper generation plug into the same stage list.

The image (see `Dockerfile`) adds ffmpeg, alass, ffsubsync and webrtcvad; the
Python code here only uses the standard library plus `webrtcvad`/`numpy` from
`requirements.txt`.
"""

__all__ = ["__version__"]

__version__ = "0.1.0"
