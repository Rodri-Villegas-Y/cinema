"""Cinema subtitle worker (T10 skeleton).

Polls the backend's internal HTTP API for subtitle jobs (contract L22),
reports stage progress and posts results. The real search / sync / translate /
generate stages arrive in T11–T14; T10 ships the loop plus the `sidecar`
stage (subtitle files that already sit next to the video).

Stdlib only, on purpose: the container has no dependency to install or audit
until a task actually needs one.
"""

__all__ = ["__version__"]

__version__ = "0.1.0"
