"""Cue-aware subtitle translation: SRT round-trip, text rules, guards (L40).

A subtitle is not a document: every cue has to keep its id and timings, and a
translation has to look like a subtitle when it lands in the player. This
module is the whole transformation, pure and testable, on top of a
`Translator`:

    cues = parse_srt(text)            # ids, timing lines, blank lines kept
    translate_srt(text, "en", "es", translator) -> (new_text, stats)

Text rules (design L40 rule 3), for one cue:

- `<i> <b> <u>` and `{\\an8}`-style position markers are stripped before the
  engine sees the text and re-applied around the whole cue (nested in the order
  they appeared).
- Dialogue dashes (`- Hi` / `- Hello`) are translated line by line and the dash
  is put back; the two speakers never share one sentence.
- Soft-wrapped lines of one sentence are joined for translation and re-wrapped
  to at most two balanced lines of ~`WRAP_WIDTH` characters.
- `♪`/`♫`-only lines are kept verbatim and never sent to the engine.
- Text inside `[..]`/`(..)` is translated and the brackets are put back.
- Numbers and names are left to the engine: no rule rewrites them.

Guards (rule 3): an empty answer, an answer longer than `MAX_OUTPUT_RATIO` times
its source, or one that repeats an n-gram in a loop is retried once with
`no_repeat_ngram_size=3` (the local engine honours it, the chat engines ignore
it); when it is still bad the cue keeps its **source text** and is counted in
`kept_source`, so one bad cue never loses the subtitle.

Batching: up to `batch_size` cues go to the engine at once, each batch carrying
the `CONTEXT_CUES` preceding cues as context for the chat engines.
"""

from __future__ import annotations

import logging
import re
import time
from dataclasses import dataclass, field
from typing import Iterable, Sequence

from ..subtitle_text import normalize_newlines
from .base import (
    TranslationFailed,
    TranslationTimeout,
    UnsupportedPair,
    engine_of,
    model_of,
    normalize_code,
)

#: Default cues per engine call (the local models are tuned for short batches).
DEFAULT_BATCH_SIZE = 40
#: Preceding cues handed to the chat engines as context.
CONTEXT_CUES = 3
#: A subtitle line is ~42 characters on a TV at a readable size.
WRAP_WIDTH = 42
#: A cue may have at most this many lines after re-wrapping.
MAX_LINES = 2
#: Output longer than this multiple of its source is a model failure.
MAX_OUTPUT_RATIO = 4
#: The retry asks the local models not to repeat an n-gram this long.
RETRY_NGRAM_SIZE = 3
#: A 1–3 word phrase repeated this many times in a row is a loop.
MIN_NGRAM_REPEATS = 4
#: Characters that only decorate music.
MUSIC_CHARS = " \t\u00a0♪♫♬♩♭♮"

_ARROW = "-->"
#: `<i>`, `</i>`, `<b>`, `<u>` — the tags SRT players honour.
_FORMAT_TAG = re.compile(r"</?(i|b|u)\s*>", re.IGNORECASE)
#: ASS/SSA-style position markers such as `{\an8}`.
_POSITION_MARK = re.compile(r"\{\\[a-z]+\d+\}")
#: Text that is wholly bracketed: `[door slams]`, `(phone rings)`.
_BRACKETED = re.compile(r"^\[(?P<square>.+)\]$|^\((?P<round>.+)\)$")
_DASH = re.compile(r"^-\s*")


@dataclass(frozen=True)
class Cue:
    """One block of the file: a cue, or a raw block kept verbatim.

    A cue has a timing line (and usually an id); a raw block (a `WEBVTT`
    header, a comment) has neither and is copied through untouched.
    """

    number: str | None
    timing: str | None
    lines: tuple[str, ...]


@dataclass(frozen=True)
class Segment:
    """One piece of a cue that the engine sees as a single string."""

    text: str
    keep: bool = False
    dash: bool = False
    #: `"[]"` or `"()"` when the whole text was bracketed, else `""`.
    wrapper: str = ""
    #: Leading/trailing music notes, re-applied verbatim (`♪`, `♫`): models
    #: tend to rewrite them (`*`), so they never reach the engine.
    lead: str = ""
    trail: str = ""


@dataclass(frozen=True)
class CuePlan:
    """How one cue is translated and re-rendered."""

    marks: tuple[str, ...]
    tags: tuple[str, ...]
    segments: tuple[Segment, ...]
    lines: tuple[str, ...]

    @property
    def translatable(self) -> list[int]:
        """Indexes of the segments that go to the engine."""
        return [index for index, segment in enumerate(self.segments) if not segment.keep]


@dataclass(frozen=True)
class TranslationStats:
    """What one subtitle translation cost, for the log line and the CLI."""

    cues: int
    translated: int
    kept_source: int
    seconds: float
    engine: str
    model: str | None = None

    @property
    def cues_per_second(self) -> float:
        """Throughput of the run (`0.0` when it was instantaneous)."""
        return (self.translated / self.seconds) if self.seconds > 0 else 0.0

    def to_payload(self) -> dict[str, object]:
        """The JSON body of the CLI and the log line."""
        return {
            "cues": self.cues,
            "translated": self.translated,
            "kept_source": self.kept_source,
            "seconds": round(self.seconds, 3),
            "engine": self.engine,
            "model": self.model,
            "cues_per_second": round(self.cues_per_second, 2),
        }


# -- SRT parsing and rendering (text-preserving) ---------------------------


def parse_srt(text: str) -> list[Cue]:
    """Split an SRT (or a WebVTT-ish document) into cues and raw blocks.

    Lossless for a well-formed file: `render_srt(parse_srt(text)) == text` after
    newline normalisation (one trailing newline, LF line endings). Blank lines
    separate blocks, so a deliberate blank line inside a cue is normalised away.
    """
    if not isinstance(text, str):
        return []
    normalized = normalize_newlines(text)
    if not normalized.strip():
        return []

    blocks: list[list[str]] = []
    current: list[str] = []
    for line in normalized.split("\n"):
        if not line.strip():
            if current:
                blocks.append(current)
                current = []
            continue
        current.append(line)
    if current:
        blocks.append(current)

    cues: list[Cue] = []
    for block in blocks:
        if _ARROW in block[0]:
            cues.append(Cue(None, block[0], tuple(block[1:])))
        elif len(block) > 1 and _ARROW in block[1]:
            cues.append(Cue(block[0], block[1], tuple(block[2:])))
        else:
            cues.append(Cue(None, None, tuple(block)))
    return cues


def render_srt(cues: Sequence[Cue]) -> str:
    """Render cues back to SRT text (one trailing newline, LF endings)."""
    blocks: list[str] = []
    for cue in cues:
        if cue.timing is None:
            blocks.append("\n".join(cue.lines))
            continue
        parts: list[str] = []
        if cue.number is not None:
            parts.append(cue.number)
        parts.append(cue.timing)
        parts.extend(cue.lines)
        blocks.append("\n".join(parts))
    if not blocks:
        return ""
    return "\n\n".join(blocks) + "\n"


# -- pure text rules -------------------------------------------------------


def wrap_text(
    text: str, width: int = WRAP_WIDTH, max_lines: int = MAX_LINES
) -> list[str]:
    """Wrap to at most `max_lines` balanced lines of about `width` characters.

    One line when it fits. Otherwise the words are split into blocks whose
    longest line is as short as possible and whose lengths are as even as
    possible, so a two-line cue looks like a subtitle instead of a greedy first
    line and a stub. A word longer than `width` is never broken; when no split
    keeps every line within `width`, the lines may be wider rather than losing
    a word.
    """
    words = (text or "").split()
    if not words:
        return []
    joined = " ".join(words)
    if len(joined) <= width:
        return [joined]
    return _balanced(words, max(2, int(max_lines))) or [joined]


def _balanced(words: Sequence[str], count: int) -> list[str] | None:
    """The most balanced split of `words` into exactly `count` lines."""
    if count <= 1:
        return [" ".join(words)]
    if len(words) < count:
        return [" ".join(words)]
    best: tuple[int, int, list[str]] | None = None
    for index in range(1, len(words) - count + 2):
        tail = _balanced(words[index:], count - 1)
        if tail is None:
            continue
        lines = [" ".join(words[:index]), *tail]
        longest = max(len(line) for line in lines)
        spread = longest - min(len(line) for line in lines)
        # The narrowest block first, then the most even one.
        candidate = (longest, spread, lines)
        if best is None or candidate[:2] < best[:2]:
            best = candidate
    return None if best is None else best[2]


def repeated_ngram(
    text: str, *, max_ngram: int = 3, min_repeats: int = MIN_NGRAM_REPEATS
) -> str | None:
    """The 1–3 word phrase a model got stuck on, or `None`.

    A loop looks like `muy muy muy muy` or `que si que si que si que si`: the
    same phrase `min_repeats` times in a row. Repetition is legitimate in
    subtitles (`No, no, no!`), so the bar is deliberately high.
    """
    words = (text or "").lower().split()
    for size in range(1, max_ngram + 1):
        step = size * min_repeats
        for start in range(0, max(0, len(words) - step + 1)):
            phrase = words[start : start + size]
            repeats = 1
            position = start + size
            while words[position : position + size] == phrase:
                repeats += 1
                position += size
            if repeats >= min_repeats:
                return " ".join(phrase)
    return None


def is_degenerate(source: str, output: str) -> bool:
    """True when a model answer cannot be shown as this cue's translation."""
    if not isinstance(output, str) or not output.strip():
        return True
    if len(output) > MAX_OUTPUT_RATIO * len(source):
        return True
    return repeated_ngram(output) is not None


def _is_music_only(text: str) -> bool:
    """True when nothing but music notes and spaces is left."""
    return not text.strip(MUSIC_CHARS)


def _split_music(text: str) -> tuple[str, str, str]:
    """Split a line into `(leading notes, core, trailing notes)`.

    A model asked to translate `♪ La la ♪` tends to answer `* La la *` (seen live
    with OPUS-MT), so the notes are taken out of the text the engine sees and put
    back around the translation. `(``, ``"La la"``, ``♪)`` when there are none.
    """
    stripped = (text or "").strip()
    lead = ""
    trail = ""
    match = re.match(r"[\s♪♫♬♩♭♮]+", stripped)
    if match is not None and any(char in MUSIC_CHARS for char in match.group(0)):
        lead = "".join(match.group(0).split())
        stripped = stripped[len(match.group(0)) :]
    match = re.search(r"[\s♪♫♬♩♭♮]+$", stripped)
    if match is not None and any(char in MUSIC_CHARS for char in match.group(0)):
        trail = "".join(match.group(0).split())
        stripped = stripped[: match.start()]
    return lead, stripped.strip(), trail


def _content_segment(text: str, *, dash: bool = False) -> Segment:
    """Build the segment of one line: notes and brackets out, text in."""
    lead, core, trail = _split_music(text)
    if not core:
        # A music-only line is kept exactly as written (notes and all).
        return Segment(text.strip(), keep=True, dash=dash)
    bracket = _bracketed(core)
    if bracket is not None:
        return Segment(
            bracket[1],
            dash=dash,
            wrapper=bracket[0],
            lead=lead,
            trail=trail,
        )
    return Segment(core, dash=dash, lead=lead, trail=trail)


def _is_dash(line: str) -> bool:
    return line.lstrip().startswith("- ") or line.lstrip().startswith("-\u00a0")


def _strip_dash(line: str) -> str:
    return _DASH.sub("", line.strip(), count=1).strip()


def _bracketed(text: str) -> tuple[str, str] | None:
    """`[door slams]` → `("[]", "door slams")`; anything else → `None`."""
    match = _BRACKETED.match(text.strip())
    if match is None:
        return None
    if match.group("square") is not None:
        return "[]", match.group("square")
    return "()", match.group("round")


def split_formatting(
    lines: Iterable[str],
) -> tuple[tuple[str, ...], tuple[str, ...], list[str]]:
    """Pull `{\\anN}` markers and `<i>/<b>/<u>` tags out of a cue's lines.

    Returns `(marks, tags, body)`: the position markers and the tag names in the
    order they first appeared (both re-applied around the whole cue later), and
    the text lines with the markup removed.
    """
    marks: list[str] = []
    tags: list[str] = []
    body: list[str] = []
    for line in lines:
        for match in _POSITION_MARK.finditer(line):
            if match.group(0) not in marks:
                marks.append(match.group(0))
        for match in _FORMAT_TAG.finditer(line):
            name = match.group(1).lower()
            if name not in tags:
                tags.append(name)
        cleaned = _POSITION_MARK.sub("", line)
        cleaned = _FORMAT_TAG.sub("", cleaned)
        body.append(cleaned.rstrip())
    return tuple(marks), tuple(tags), body


def plan_cue(lines: Sequence[str]) -> CuePlan:
    """Decide how one cue is translated and re-rendered (see the module doc)."""
    marks, tags, body = split_formatting(lines)
    segments: list[Segment] = []

    content = [line for line in body if line.strip()]
    if any(_is_dash(line) for line in content):
        # Dialogue: one speaker per line, the dash goes back on its own line.
        for line in content:
            dash = _is_dash(line)
            text = _strip_dash(line) if dash else line.strip()
            segments.append(_content_segment(text, dash=dash))
    else:
        prose: list[str] = []
        for line in content:
            if _is_music_only(line):
                if prose:
                    segments.append(_content_segment(" ".join(prose)))
                    prose = []
                segments.append(_content_segment(line.strip()))
            else:
                prose.append(line.strip())
        if prose:
            segments.append(_content_segment(" ".join(prose)))

    return CuePlan(
        marks=marks, tags=tags, segments=tuple(segments), lines=tuple(lines)
    )


def _render_plan(plan: CuePlan, translations: Sequence[str]) -> tuple[str, ...]:
    """Render a translated plan back to cue text lines."""
    if not plan.segments:
        return plan.lines

    out: list[str] = []
    pending = iter(translations)
    for segment in plan.segments:
        if segment.keep:
            out.append(
                ("- " if segment.dash else "")
                + segment.lead
                + segment.text
                + segment.trail
            )
            continue
        value = next(pending, "")
        value = " ".join((value or "").split())
        if segment.wrapper:
            value = f"{segment.wrapper[0]}{value}{segment.wrapper[1]}"
        if segment.lead:
            value = f"{segment.lead} {value}"
        if segment.trail:
            value = f"{value} {segment.trail}"
        lines = wrap_text(value)
        if segment.dash:
            lines[0] = f"- {lines[0]}"
        out.extend(lines)

    if not out:
        return plan.lines
    if plan.tags:
        opening = "".join(f"<{tag}>" for tag in plan.tags)
        closing = "".join(f"</{tag}>" for tag in reversed(plan.tags))
        out[0] = opening + out[0]
        out[-1] = out[-1] + closing
    if plan.marks:
        out[0] = "".join(plan.marks) + out[0]
    return tuple(out)


# -- the whole job ---------------------------------------------------------


@dataclass
class _CueJob:
    """One cue in flight: its plan and the answers collected so far."""

    cue: Cue
    plan: CuePlan | None
    translations: list[str | None] = field(default_factory=list)
    keep_source: bool = False

    @property
    def is_cue(self) -> bool:
        return self.cue.timing is not None


def translate_srt(
    text: str,
    src: str,
    tgt: str,
    translator: object,
    batch_size: int | None = None,
    deadline: float | None = None,
    *,
    clock=time.monotonic,
    logger: logging.Logger | None = None,
) -> tuple[str, TranslationStats]:
    """Translate every cue of an SRT text, keeping ids and timings.

    `deadline` is an absolute `clock()` value: once it passes, the next batch
    raises `TranslationTimeout` instead of starting. `TranslationFailed` is
    handled inside (per cue retry, then the cue keeps its source text);
    `TranslationUnavailable`/`UnsupportedPair`/`TranslationTimeout` propagate so
    the caller can report them once.
    """
    log = logger or logging.getLogger("cinema_worker.translation")
    source_language = normalize_code(src)
    target_language = normalize_code(tgt)
    if source_language == target_language:
        raise UnsupportedPair(
            f"source and target language are both {source_language or 'missing'!r}"
        )

    started = clock()
    cues = parse_srt(text)
    if not cues:
        log.info("nothing to translate: the subtitle has no cues")
        return text, TranslationStats(
            cues=0,
            translated=0,
            kept_source=0,
            seconds=max(0.0, clock() - started),
            engine=engine_of(translator),
            model=model_of(translator),
        )

    jobs = [
        _CueJob(
            cue=cue,
            plan=plan_cue(cue.lines) if cue.timing is not None else None,
        )
        for cue in cues
    ]
    for job in jobs:
        if job.plan is not None:
            job.translations = [None] * len(job.plan.segments)

    size = _batch_size(batch_size)
    history: list[str] = []
    for chunk in _chunks(jobs, size):
        if deadline is not None and clock() > deadline:
            raise TranslationTimeout(
                f"the translation deadline ({float(deadline):.0f}s) passed after "
                f"{len(history)} cue(s)"
            )
        _run_chunk(
            chunk,
            translator=translator,
            src=source_language,
            tgt=target_language,
            context=history[-CONTEXT_CUES:],
            log=log,
        )
        for job, _index in chunk:
            if job.plan is None:
                continue
            for segment_index in job.plan.translatable:
                history.append(job.plan.segments[segment_index].text)

    rendered: list[Cue] = []
    kept_source = 0
    cue_count = 0
    for job in jobs:
        if job.plan is None:
            rendered.append(job.cue)
            continue
        cue_count += 1
        answers = [
            job.translations[index] for index in job.plan.translatable
        ]
        if job.keep_source or any(answer is None for answer in answers):
            kept_source += 1
            rendered.append(job.cue)
            continue
        rendered.append(
            Cue(
                number=job.cue.number,
                timing=job.cue.timing,
                lines=_render_plan(job.plan, [answer or "" for answer in answers]),
            )
        )

    return render_srt(rendered), TranslationStats(
        cues=cue_count,
        translated=cue_count - kept_source,
        kept_source=kept_source,
        seconds=max(0.0, clock() - started),
        engine=engine_of(translator),
        model=model_of(translator),
    )


def _batch_size(value: int | None) -> int:
    try:
        size = int(value) if value is not None else DEFAULT_BATCH_SIZE
    except (TypeError, ValueError):
        return DEFAULT_BATCH_SIZE
    return size if size > 0 else DEFAULT_BATCH_SIZE


def _chunks(
    jobs: Sequence[_CueJob], size: int
) -> list[list[tuple[_CueJob, int]]]:
    """Group the translatable units of up to `size` cues per engine call."""
    chunks: list[list[tuple[_CueJob, int]]] = []
    current: list[tuple[_CueJob, int]] = []
    cues_in_chunk = 0
    last_job: _CueJob | None = None
    for job in jobs:
        if job.plan is None:
            continue
        units = [(job, index) for index in job.plan.translatable]
        if not units:
            continue
        if job is not last_job:
            if cues_in_chunk >= size and current:
                chunks.append(current)
                current = []
                cues_in_chunk = 0
            cues_in_chunk += 1
            last_job = job
        current.extend(units)
    if current:
        chunks.append(current)
    return chunks


def _run_chunk(
    chunk: Sequence[tuple[_CueJob, int]],
    *,
    translator: object,
    src: str,
    tgt: str,
    context: Sequence[str],
    log: logging.Logger,
) -> None:
    """Translate one chunk, with the per-cue and per-batch fallbacks."""
    texts = [job.plan.segments[index].text for job, index in chunk]  # type: ignore[union-attr]
    try:
        answers = _ask(translator, texts, src, tgt, context=context)
    except TranslationFailed as exc:
        log.warning(
            "translating %d cue(s) failed (%s); retrying them one by one",
            len(texts),
            exc,
        )
        answers = []
        for text in texts:
            try:
                answers.extend(_ask(translator, [text], src, tgt, context=context))
            except TranslationFailed as single:
                log.warning("keeping the source text of one cue (%s)", single)
                answers.append(None)

    _store(chunk, answers, translator=translator, src=src, tgt=tgt, context=context, log=log)


def _store(
    chunk: Sequence[tuple[_CueJob, int]],
    answers: Sequence[str | None],
    *,
    translator: object,
    src: str,
    tgt: str,
    context: Sequence[str],
    log: logging.Logger,
) -> None:
    """Keep the good answers; retry the degenerate ones once, then give up."""
    bad: list[int] = []
    for position, (job, index) in enumerate(chunk):
        answer = answers[position] if position < len(answers) else None
        source = job.plan.segments[index].text  # type: ignore[union-attr]
        if answer is None or is_degenerate(source, answer):
            bad.append(position)
            continue
        job.translations[index] = answer

    if not bad:
        return

    retry_texts = [chunk[position] for position in bad]
    texts = [job.plan.segments[index].text for job, index in retry_texts]  # type: ignore[union-attr]
    log.info(
        "retrying %d cue(s) with no_repeat_ngram_size=%d", len(texts), RETRY_NGRAM_SIZE
    )
    try:
        retried = _ask(
            translator,
            texts,
            src,
            tgt,
            context=context,
            no_repeat_ngram_size=RETRY_NGRAM_SIZE,
        )
    except TranslationFailed as exc:
        log.warning("the retry failed too (%s); keeping the source text", exc)
        retried = []

    for position, (job, index) in enumerate(retry_texts):
        answer = retried[position] if position < len(retried) else None
        if answer is not None and not is_degenerate(texts[position], answer):
            job.translations[index] = answer
        else:
            job.keep_source = True


def _ask(
    translator: object,
    texts: Sequence[str],
    src: str,
    tgt: str,
    *,
    context: Sequence[str] = (),
    no_repeat_ngram_size: int | None = None,
) -> list[str | None]:
    """One engine call, validating the answer's shape."""
    answers = translator.translate(  # type: ignore[attr-defined]
        list(texts),
        src,
        tgt,
        context=tuple(context),
        no_repeat_ngram_size=no_repeat_ngram_size,
    )
    answers = list(answers or ())
    if len(answers) != len(texts):
        raise TranslationFailed(
            f"the engine returned {len(answers)} text(s) for {len(texts)} cue(s)"
        )
    return answers


__all__ = [
    "CONTEXT_CUES",
    "Cue",
    "CuePlan",
    "DEFAULT_BATCH_SIZE",
    "is_degenerate",
    "MAX_LINES",
    "MAX_OUTPUT_RATIO",
    "parse_srt",
    "plan_cue",
    "render_srt",
    "repeated_ngram",
    "RETRY_NGRAM_SIZE",
    "Segment",
    "split_formatting",
    "translate_srt",
    "TranslationStats",
    "wrap_text",
    "WRAP_WIDTH",
]
