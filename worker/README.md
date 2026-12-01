# Subtitle worker (Python 3.12)

Background container that keeps the subtitle of every imported movie up to
date. It talks to the backend over an **internal HTTP API** and never opens
the database (the SQLite file lives on a Docker Desktop bind mount, where
cross-container locking is not reliable).

T10 built the loop, the contract and the `sidecar` stage; **T11** adds the
`opensubtitles` stage (hash-first search, ranked candidates, quota-aware
one-at-a-time downloads, cache); **T12** adds sync and validation (score every
candidate against the film's speech, fix the bad ones with alass/ffsubsync);
**T13** adds the `translate` stage (free OPUS-MT models converted to
CTranslate2 at image build time, or an Ollama / OpenAI-compatible chat model);
**T14** adds the `generate` stage (faster-whisper transcription with VAD,
translated into the wanted language, GPU-yielding); **T17b** adds the activity
detail of every stage progress call (the per-item log the user sees, L51).

- Design: `docs/ARCHITECTURE.md` § *Subtitle pipeline* and § *Components >
  Subtitle worker*.
- Plan and contract: `odd/tasks/cinema-phase1.md` (T10 contract **L22**, T11
  design **L24**, T12 design **L36**, T13 design **L40**).

## What the worker does

1. Claims one job at a time from the backend: the oldest item whose media is
   `ready`, whose subtitle state is `pending`, and whose `subtitle_retry_at`
   is unset or already past.
2. Reports `searching` progress.
3. Runs the stages in order, keeping the tracks each one produced:
   `sidecar` → `opensubtitles` → `translate` → `generate`. It stops as soon as
   every wanted language is covered, so a local `.srt` never costs an
   OpenSubtitles download and a translation never runs for a language that
   arrived. The `opensubtitles` stage validates (and, in T12, synchronises)
   every download against the film's own speech before delivering it;
   `translate` turns a track an earlier stage left behind into a language that
   is still missing; `generate` transcribes the film when nothing was found.
   The backend progress calls carry a short `detail` that becomes the item's
   activity log (see *Activity detail* below).
4. Posts the result: `ready` with all tracks, `none`, or — when a source asked
   for one — `none` plus `retryAfterSeconds` and a short `detail`.
5. Sleeps `WORKER_POLL_SECONDS` only when the queue was empty.

Failures: a stage raising posts `{state: "failed", error}` and the loop keeps
polling. A backend that is not up yet (or a token file that does not exist
yet) is retried with exponential backoff, capped at 60 s. `SIGTERM`/`SIGINT`
finish the job in flight and exit `0`.

### Activity detail (T17b, L51)

The pipeline reports one progress call per stage **before** it runs, with
`detail: null`. Each stage adds short, secret-free, human lines with the same
state, and every report is advisory: a backend hiccup is logged and the job
keeps going (a `detail` is trimmed to 500 characters, what the backend stores).
Never included: credentials, tokens, API keys, paths beyond a basename, or
magnet/URL query strings. The logs look like this (Spanish wanted):

| Stage | Detail |
| ----- | ------ |
| `sidecar` | `found es` / `found es, en` / `no sidecar subtitles` |
| `opensubtitles` | `hash match found`, else `searching by imdb id` when the hash misses; `candidate 1/3: score 0.45, synced with alass, accepted` (or `rejected`), `candidate 1/3: rejected (not a subtitle)` / `(empty download)`; `quota exhausted, retry at 22:15 UTC`; `no candidates` |
| `translate` | `translating en → es (748 cues)` then `translated: 748 cues in 14.3 s` |
| `generate` | `transcribing in ko (model small, cpu)`, `transcribed: 36 cues`, `language detection not trusted: de 52%`, `waiting: playback is transcoding` |
| any stage | `<stage> found nothing` — the stage ended without producing a track |

Per-candidate scores only exist when sync/validation is on (`SUBTITLE_SYNC`,
default `auto`); with `off` the stage still reports the candidates it throws
away. A translation failure keeps its own `detail` in the job result (for
example `translation timeout: …`), unchanged.

### `sidecar`

Looks next to the video for subtitles that are already there:

| File next to the video    | Result                     |
| ------------------------- | -------------------------- |
| `<basename>.es.srt`       | track `es`                 |
| `<basename>.es.vtt`       | track `es`                 |
| `<basename>.spa.srt`      | track `spa` (2–3 letters)  |
| `<basename>.srt`          | track `und` (unknown)      |
| `<basename>.es.forced.srt`| skipped (`forced`)         |
| anything for another language | skipped                |
| anything outside `LIBRARY_DIR` | rejected               |

`.srt` wins over `.vtt` for the same language, and tracks come back in the
requested language order with `und` last.

### `opensubtitles` (L24)

Registered **only** when `OPENSUBTITLES_API_KEY`, `OPENSUBTITLES_USERNAME`
and `OPENSUBTITLES_PASSWORD` are all set; otherwise one log line says the
source is disabled and the pipeline is just `sidecar`.

For each wanted language the search order is:

1. `moviehash` — the OpenSubtitles hash of the file itself (size + first and
   last 64 KiB), so the subtitle was made for *this* rip. Files under 128 KiB
   have no hash and are skipped.
2. `imdb_id` — numeric, without `tt` or leading zeros (`tt0083658` → `83658`).
3. `tmdb_id`.

All hits are deduplicated by `file_id` and ranked (`cinema_worker/ranking.py`):
requested language, hash match, `from_trusted`, not `hearing_impaired`,
release-name similarity to the video file (resolution/source/codec/group
tokens weigh more), then `download_count`. AI/machine translations are used
only when nothing else exists.

Candidates are then tried **one at a time**: a download happens only when the
previous candidate failed validation, so the daily allowance is never spent on
a guess. The file is decoded UTF-8 → cp1252 → Latin-1, must contain a `-->`
cue, and HTML, empty bodies and files over 2 MB are rejected. A `validator`
hook (T11) and a `verdict_provider` hook (T12) make the accept decision
pluggable.

The accepted file is written as `<video basename>.<lang>.srt` next to the
video (atomic temp+rename, mode `644`), because that is what the backend serves
and what T12 syncs.

Nothing found for a wanted language → English is tried last (unless it was
already wanted) and stored as `<basename>.en.srt`; T13 translates it later.

### `translate` (T13, L40)

The last stage. It runs when a wanted language is still missing after
`sidecar`/`opensubtitles` **and** one of those stages left a track in another
language next to the video:

```
<basename>.en.srt   (from OpenSubtitles' English fallback, a sidecar, …)
        │  translate en → es
        ▼
<basename>.es.srt   track {language: "es", source: "translated", autoGenerated: true}
```

The English track stays: the pipeline keeps every track the earlier stages
produced, so the player lists the original *and* the translation (marked
"(auto)"). The source preference is `en` first, then any other language the
engine has a pair (or a pivot) for; a track with no language
(`<basename>.srt` = `und`) is never a source — nothing can honestly claim to
translate "unknown". The file is written atomically (temp + rename, mode `644`)
in the same directory as the video, plain SRT with the **source timings copied
verbatim** (the source was already validated by T12). Progress `translating`
is reported once per job and one INFO line records the work:

```
translated en to es: cues=775 units=903 kept_source=3 seconds=41.2 engine=local model=opus-mt-en-es
```

`TRANSLATION_ENGINE=off` does not register the stage at all. A misconfigured
chat engine is logged once and the stage is skipped. Inside the stage nothing
raises: a timeout, an unavailable engine or a failed batch ends the job with
the source-language track and a `detail` (`translation timeout: …`,
`translation engine unavailable: …`, `translation failed: …`), never with a lost
subtitle. A run that kept *every* cue as source is treated as a failure too —
delivering a copy of the source under a translated label would be a lie.

#### Engines

| `TRANSLATION_ENGINE` | What it is | Cost |
| -------------------- | ---------- | ---- |
| `local` (default) | Helsinki-NLP **OPUS-MT** Marian models converted to CTranslate2 int8 at image build, CPU only | free, offline, ~1 s for 6 cues |
| `ollama` | a chat model on an Ollama server (`${OLLAMA_BASE_URL}/v1`, no key) | needs the Ollama service + RAM/VRAM |
| `openai-compatible` | any OpenAI-compatible API (`OPENAI_BASE_URL` + `OPENAI_API_KEY`, key optional for local servers) | network / per-token cost |
| `off` | no translate stage | — |

The two chat engines share **one** client (`translation/chat.py`): batches of
`TRANSLATION_BATCH_SIZE` (default 40) cues plus the 3 preceding units (sentences
since T13b) as context, a system prompt that asks for a JSON array of exactly N
strings, and a hard validation of that answer (length, string types). A
wrong-shaped answer or a 5xx halves the batch and retries; a single cue that
still fails is retried alone and then keeps its source text. `401/403/404` mean
the engine is
misconfigured and stop the stage immediately. The api key travels in the
`Authorization` header and never appears in a log line (nor does the prompt).

The local engine is **sentence-level**: each text it is given is translated on
its own, without the surrounding dialogue, and `cues.py` gives it one sentence at
a time (a cue with several sentences used to lose all but one of them, see the
sentence-splitting row below). That is the quality price of being free and
offline. Measured on a hand-written English SRT inside the image (6 cues:
italic, two-speaker dashes, `♪`, `[brackets]`, two-line, long line): 5 cues
translated and the `♪` lyric kept as source (the model answered a "la la la"
loop and the guard rejected it), **1.1 s** in a cold container on a Ryzen 7
5800X (0.39 s for the same file once warm), accents, tags, dashes and line
breaks intact. Idiomatic context-sensitive lines suffer (`wrapped by the author`
→ `envuelta por el autor`); use a chat engine when that matters.

#### Cue handling (`translation/cues.py`, pure and tested)

A subtitle is not a document. Before the engine sees a cue, this module removes
the markup and splits it into the pieces that must stay separate; afterwards it
puts everything back:

| In the cue | What happens |
| ---------- | ------------ |
| `<i> <b> <u>` | stripped, translated, re-applied around the whole cue (nested in order) |
| `{\an8}` (and other `{\anN}`) | kept, moved to the very start of the cue |
| `- Hi` / `- Hello` (two speakers) | translated **per line**, the dash goes back on its line |
| **several sentences in one cue or line** | **each sentence is its own engine item**, the answers are rejoined with one space and re-wrapped (T13b) |
| soft-wrapped lines | joined into one sentence for translation, re-wrapped to ≤ 2 balanced lines of ~42 chars |
| `♪`/`♫` | music-only lines are kept verbatim and never sent to the engine; notes around words are taken out of the text and put back (a live run answered `* La la *` for `♪ La la ♪`) |
| `[door slams]` / `(phone rings)` | the inner text is translated, the brackets are preserved |
| numbers, names | left to the engine: no rule rewrites them |
| ids and timings | never touched; blocks (`WEBVTT` header, comments) pass through |

**Why the sentence split (T13b, L41).** The local Marian models answer only part
of a cue that holds several sentences and silently drop the rest. Measured on
the real English subtitle of Blade Runner (748 cues, **109 with 2+ sentences**):
`A tortoise? What's that?` → `¿Una tortuga?`, `No. Four. Two, two, four.` →
`Dos, dos, cuatro.`, `Cold! Those are my eyes! Freezing!` → `¡Esos son mis ojos!`.
The splitter is deliberately conservative, because a wrong split is worse than
a long item:

- it splits after a run of `.`, `?`, `!`, `…` (`?!`, `...`) only when a space and
  then an uppercase letter, a digit, an opening quote, `¿`/`¡` or a dash-dialogue
  marker follow; a lowercase word continues the sentence;
- never after `Mr.`, `Mrs.`, `Ms.`, `Dr.`, `Prof.`, `St.`, `Sr.`, `Jr.`, `vs.`,
  `etc.`, after `No.`/`Nr.` in front of a number, after a single-letter initial
  (`J. F.`, `J.F.`) or a dotted abbreviation (`U.S.`), inside a decimal (`3.5`);
- an ellipsis is a hesitation, not an end: `Well... I guess` stays one item;
- joining the result with one space gives back the whitespace-normalised input,
  so nothing but the space between sentences can change.

Every sentence is one more item of the same batched engine call, so the extra
units do not add a request; the translated sentences are rejoined with a single
space, and the re-wrapping, tags, dashes and brackets behave exactly as before.

Guards around a bad answer: an **empty** output, an output longer than **4×** its
source, or one that repeats a 1–3 word n-gram **4+ times** in a row is retried
once with `no_repeat_ngram_size=3` (honoured by the local models, ignored by the
chat engines); the guard runs **per sentence** (the sentence is what the engine
was given, so that is what its length is compared with). If a sentence is still
bad, **its whole cue keeps its source text** (a half-translated cue reads worse
than an English one) and every sentence of it is counted in `kept_source`, so
one bad sentence never loses the subtitle. The stats report `cues` and `units`
(sentences), e.g. `cues=775 units=903 kept_source=0`.

#### Models, licensing and how to add a pair

The models are converted **at image build time** (a throwaway stage with CPU
torch + transformers runs `ct2-transformers-converter --quantization int8`) into
`/opt/models/opus-mt-<src>-<tgt>` with `model.bin`, `source.spm`, `target.spm`
and a `meta.json` (pair, source repo, commit revision, license, converter
version). The final image copies only `/opt/models` plus the CTranslate2 runtime
and sentencepiece: **no torch, no transformers**.

- **License: Apache-2.0** (Helsinki-NLP OPUS-MT), which is why it can be the
  default of an AGPL repository. NLLB-200 — the obvious multilingual
  alternative — is **CC-BY-NC-4.0** and was rejected for that reason.
- Size: **82 MB** per pair int8 (en-es). Default build: `en-es` only.
- Reproducibility: known repositories are pinned to a **commit hash**
  (`PINNED_REVISIONS` in `tools/build_translation_models.py`, resolved on the
  Hub); an unpinned pair prints a warning and builds from the default branch.
  torch/transformers/ctranslate2/huggingface_hub are pinned in
  `requirements-translation-build.txt`, the runtime in
  `requirements-translation.txt`.
- `TRANSLATION_PAIRS` is a **build arg**, not a runtime setting:

  ```bash
  docker compose build --build-arg TRANSLATION_PAIRS="en-es ko-en" worker
  docker compose up -d worker
  ```

  `ko-en` + `en-es` is the Korean case: `ko → en → es` is pivoted through
  English automatically when the direct pair is missing (the same path T14
  needs). `python -m cinema_worker.translate_tool pairs` lists what an image
  actually has.

#### Translate CLI

Same binary and env as the worker, so what it measures is what a job does:

```bash
docker compose run --rm --entrypoint python worker \
  -m cinema_worker.translate_tool translate /tmp/in.en.srt /tmp/out.es.srt \
  --from en --to es [--engine local|ollama|openai-compatible] [--batch-size N] \
  [--max-seconds S] [--threads N]

docker compose run --rm --entrypoint python worker \
  -m cinema_worker.translate_tool pairs [--models-dir DIR]
```

JSON stats on **stdout**, human lines on **stderr**, non-zero exit on failure:

```json
{
  "cues": 6, "units": 6, "translated": 6, "kept_source": 0, "seconds": 0.385,
  "cues_per_second": 15.57, "engine": "local", "model": "opus-mt-en-es",
  "from": "en", "to": "es", "in": "/tmp/in.en.srt", "out": "/tmp/out.es.srt"
}
```

#### Sync and validation (T12, L36)

The daily allowance is ~20 downloads, so a rejected candidate is expensive and
a mis-timed subtitle is worse. Each candidate therefore gets a verdict:

```
hash match                  → ranked first, then validated like any other (L37)
analyse (score before)
  good enough               → accept as is
  else alass → analyse      → accept its text if good
  else ffsubsync → analyse  → accept its text if good
  else                      → reject, next candidate
```

- Only the accepted variant is written next to the film: when a tool fixed the
timing, the **synced** text is delivered. The raw download stays in
  `/state/cache/opensubtitles/<file_id>.srt` (the quota is never paid twice).
- A job downloads at most `SUBTITLE_MAX_CANDIDATES` (default 3) candidates.
- When every candidate is rejected the result is `none` with a detail such as
  `best score 0.41 (alass) over 3 candidates`; T14 (Whisper) is the safety net.
- `SUBTITLE_SYNC=off` restores the exact T11 behaviour (only "looks like an
  SRT").
- If the VAD toolchain itself is broken (no `ffmpeg`, no `webrtcvad`, decode
  timeout) nothing is rejected: one warning is logged and the job falls back to
  the T11 check, so a missing tool never leaves a user without subtitles.
- One log line per candidate, no secrets:

  ```
  opensubtitles candidate file_id=4429754 hash_match=no score_before=0.312 \
  method=alass score_after=0.918 verdict=accepted \
  detail='alass sync (score 0.31 → 0.92)'
  ```

  `detail` is the verdict sentence plus anything the moved-cue guard threw
  away, so a rejected variant is visible without reading the warnings.

##### The metric (`cinema_worker/scoring.py`)

The film's speech is a byte per 30 ms frame (`vad.speech_timeline`); the
subtitle's cues become a second timeline, and both are compared:

| Key | Meaning |
| --- | ------- |
| `overlap` | share of cue time that has speech under it |
| `coverage` | share of speech time covered by a cue |
| `f1` | harmonic mean of the two (`SUBTITLE_MIN_SCORE` thresholds it) |
| `best_lag_s` | shift that aligns the cues, from FFT-quality bit cross-correlation over ±60 s; **+** means the cues are early |
| `peak_ratio` | correlation at the best lag / correlation at lag 0 |
| `cue_count`, `speech_ratio` | size of the two inputs, for calibration |

The accept rule is `|best_lag_s| <= 0.5` **and** `f1 >= SUBTITLE_MIN_SCORE`.
**Calibrated live (L37)** on four real films: correct subtitles scored f1
0.445–0.704 with |lag| ≤ 0.21 s; copies of Blade Runner shifted on purpose
(+1 … +12 s, −3 s) scored f1 0.345–0.363 with the lag equal to the shift
(1.1–12.2 s). Absolute f1 does not separate good from bad across films (a
correct Blade Runner subtitle scores below a correct Breeder one), so the
**measured offset is the real criterion** and `SUBTITLE_MIN_SCORE` (default
0.30) is only a floor against empty/garbage files. alass and ffsubsync both
brought a +4.5 s copy back to |lag| ≤ 0.15 s (f1 0.455 / 0.452) in 16 s / 19 s;
decoding a 2 h film's audio takes ~15 s (cached afterwards).

The speech timeline is cached in `STATE_DIR/vad/<key>.bin`, keyed by file size
+ `mtime_ns` + aggressiveness + frame length, so several candidates (and T14
later) decode the film once. Half a byte per second of film: ~120 kB for a
2 h movie.

##### Moved-cue guard and the alass split penalty (L38)

The global metric has a blind spot: it cannot see a tool that re-times a
*block* of cues while the rest of the file stays right. On the real
end-to-end run alass (with its own default split penalty `7`) moved 14 of 775
cues of Blade Runner by up to 61.46 s (the first cue by −61.46 s) while f1
stayed at 0.455 and the lag at +0.15 s — a global "accept".

Two changes close it:

1. **alass runs with `--split-penalty`** taken from `ALASS_SPLIT_PENALTY`
   (float, clamped to alass's own `0`–`1000`, default `30`).
2. **A guard on every synced variant.** `scoring.shift_deviation(input, output,
   tolerance_s=1.0)` pairs the cues of the tool's input and output by order and
   returns `ShiftDeviation(total, median_shift, moved)`; a different cue count
   comes back as `mismatch=True`. If the counts differ, or more than
   `SUBTITLE_MAX_MOVED_FRACTION` (default `0.005` = 4 cues in 775) of the cues
   sit further than 1 s from the median shift, the variant is dropped exactly
   like a failed run: a warning is logged, the reason goes into the verdict
   detail (`alass moved 14/775 cues independently`) and therefore into the
   per-candidate line, and the next tool — ffsubsync, a constant shift plus a
   framerate factor — gets its chance; if it fails too, the next candidate is
   downloaded. A consequence worth knowing: a candidate that needs a framerate
   stretch (cues must move by a growing amount) usually trips the guard, which
   is the intended trade — ffsubsync then fixes it.

Measured on the same +4.5 s copy of Blade Runner (775 cues), deviation from
the true timing of the delivered file (L38):

| Variant | Cues > 1 s off | Max deviation |
| ------- | -------------- | ------------- |
| alass default (`--split-penalty 7`) | **14** | 61.46 s |
| alass `--no-split` | 0 | 0.27 s |
| alass `--split-penalty 30` | 0 | 0.31 s |
| alass `--split-penalty 100` | 0 | 0.31 s |
| ffsubsync | 0 | 0.17 s |

Each run took 11–19 s. That is why the default is `30` and why the guard is
not optional: the global f1/lag simply cannot see this class of error.

##### Calibration CLI

Same binary, same env as the worker (so `STATE_DIR=/state` is the volume and
the speech timeline is cached across commands):

```bash
docker compose run --rm --entrypoint python worker \
  -m cinema_worker.synctool analyse <video> <srt> [--json]
```

Signature (JSON on stdout, human lines on stderr, non-zero exit on failure):

```text
analyse <video> <srt> [--json] [--min-score F] [--max-lag S] [--max-lag-search S]
shift   <in.srt> <out.srt> <seconds>
stretch <in.srt> <out.srt> <factor>        # e.g. 25/23.976
sync    <video> <srt> <out.srt> --method alass|ffsubsync|auto [--json] \
        [--split-penalty 0..1000] [--timeout S]
```

`sync --split-penalty` passes the flag straight to alass, so the variants in
the L38 table can be reproduced on a real film.

A calibration session, from inside the container (`LIBRARY_DIR=/library`):

```bash
cd /library/media/movies/"Blade Runner (1982) [tmdbid-78]"
# 1. what do the delivered subtitles score?
python -m cinema_worker.synctool analyse "Blade Runner (1982).mp4" "Blade Runner (1982).es.srt"
# 2. what do copies that should be rejected score?
python -m cinema_worker.synctool shift "Blade Runner (1982).es.srt" /tmp/+4.5.srt 4.5
python -m cinema_worker.synctool analyse "Blade Runner (1982).mp4" /tmp/+4.5.srt
python -m cinema_worker.synctool shift "Blade Runner (1982).es.srt" /tmp/-4.5.srt -4.5
python -m cinema_worker.synctool analyse "Blade Runner (1982).mp4" /tmp/-4.5.srt
python -m cinema_worker.synctool stretch "Blade Runner (1982).es.srt" /tmp/25-23976.srt 25/23.976
python -m cinema_worker.synctool analyse "Blade Runner (1982).mp4" /tmp/25-23976.srt
# 3. what can the tools recover from the worst copy?
python -m cinema_worker.synctool sync "Blade Runner (1982).mp4" /tmp/+4.5.srt /tmp/fixed.srt --method auto
```

Pick `SUBTITLE_MIN_SCORE` between the score of a good subtitle (should be
accepted) and of a shifted/stretched one (should not). `--state-dir ""` skips
the timeline cache; the default is `$STATE_DIR` (`/state` in the container).

Measured on a synthetic 20 s file (noise bursts = speech), in the image:

| Subtitle | f1 | `best_lag_s` | verdict |
| -------- | -- | ------------ | ------- |
| aligned | 0.976 | 0.00 | accepted |
| shifted +2.5 s | 0.147 | −2.40 | rejected |
| shifted +4.5 s | 0.378 | −4.38 | rejected |
| stretched 25/23.976 | 0.883 | −0.30 | accepted (within 0.5 s) |
| shifted +2.5 s, after real ffsubsync | 0.976 | 0.00 | accepted |

#### State file and cache (`STATE_DIR`, default `/state`)

`/state/opensubtitles.json` (mode `600`, atomic writes) keeps the API session
token + expiry, the `base_url` the login returned, the login block, and the
quota (`remaining`, `reset_at`). `/state/cache/opensubtitles/<file_id>.srt`
keeps every downloaded raw file: a re-run never pays the quota twice for the
same file. `/state/vad/<key>.bin` caches the speech timeline; `/state/sync-tmp/`
is the throwaway directory the sync tools write into (empty between runs).
Everything lives on the `worker-state` Docker volume — never on the Windows
bind mount.

#### Quota and rate limits

The free account allows a small number of downloads per day. Before a
download the worker checks `remaining`; when it is `0` and `now < reset_at` it
does not touch the API at all and asks for a retry after
`reset_at - now + 5 min` (never less than a minute). An HTTP `406` and an
exhausted state behave the same way; `429` is retried once honouring
`Retry-After`; network failures and `5xx` ask for a retry in 15 minutes;
rejected credentials ask for one in an hour and are not retried before then.
Requests are paced to at most 4 per second. The api key, the password and the
token are never logged.

Searching does not consume quota, so a retry costs a download only when it
finds something.

### `generate` (T14, L43)

The last resort, after `sidecar`/`opensubtitles`/`translate` left a wanted
language uncovered. It transcribes the film's own audio with **faster-whisper**
(VAD filter on, so it does not hallucinate over silence), then translates the
result with the same engine as `translate`:

```
<video>   ── faster-whisper ──▶  <basename>.ko.srt   (source language, auto-detected)
                                          │  translate ko → es  (OPUS-MT pivot ko→en→es)
                                          ▼
                         <basename>.es.srt   track {source: "generated", autoGenerated: true}
```

When the detected language **is** the wanted language the transcription is
delivered directly; otherwise it is translated into every still-missing wanted
language. If translation cannot cover the wanted language, the transcription
itself is kept as a `fallback` track so a successful transcription is never
thrown away.

- **Source language (T19):** the claim carries TMDB's `originalLanguage` (`ko`
  for a Korean film) and Whisper transcribes in it, instead of guessing from the
  first 30 s of audio (an English clip was once detected as German and produced
  confident gibberish). Without it (`xx`, empty, old items) Whisper detects over
  4 spread segments and an auto-detected language below 60 % confidence is
  refused rather than delivered. TMDB's `cn` (Cantonese) is sent as `yue`.
- **Model by capability:** `TRANSCRIPTION_DEVICE=auto` probes CUDA;
  `TRANSCRIPTION_MODEL=auto` picks `large-v3` (`int8_float16`) on a GPU (the
  ≥ 6 GB-VRAM assumption; weaker GPUs should set `medium`/`small`) and `small`
  (`int8`) on CPU. Models download on first use into `STATE_DIR/models`, never
  baked into the image.
- **GPU yield:** the worker shares one GPU with Jellyfin's transcoder. On a CUDA
  worker with `TRANSCRIPTION_YIELD=wait` (default) the stage asks the backend
  (`POST /playback/transcode-active`) before transcribing and again between
  segments, and defers (a retry, ~5 min) while a playback transcode is active —
  playback always wins. `TRANSCRIPTION_YIELD=off` runs anyway.
- A broken toolchain ends the job `none` with a `detail` (`transcription
  unavailable: …`, `transcription failed: …`), never `failed`: generation is a
  safety net, not a hard requirement. The GPU path needs the NVIDIA runtime +
  cuBLAS/cuDNN for CUDA 12 (see `docker-compose.gpu.yml`); the default image is
  CPU-only.

## Contract with the backend (L22 + L24)

All routes are under `/api/internal` and require
`Authorization: Bearer <token>` (else `401 {error:"unauthorized"}`):

| Route | Result |
| ----- | ------ |
| `POST /subtitle-jobs/claim` | `200 {job:{itemId, tmdbId, imdbId, title, year, filePath, languages}}`, or `204` when empty |
| `POST /subtitle-jobs/:itemId/progress` | `204`; body `{state: searching\|syncing\|translating\|generating, detail?}` |
| `POST /subtitle-jobs/:itemId/result` | `204`; body `{state: ready\|none\|failed, error?, detail?, retryAfterSeconds?, tracks:[{language, path, source, autoGenerated}]}` |
| `POST /playback/transcode-active` | `200 {transcodeActive}` — whether Jellyfin is transcoding right now (T14 GPU yield; fail-open on Jellyfin errors) |
| `POST /worker/device` | `204`; body `{device: cuda\|cpu}` — the resolved transcription device, reported once at startup (T15 capability display) |

- The token is `WORKER_TOKEN` when set, otherwise the file the backend
  generates at `DATA_DIR/worker.token` (`/data/worker.token` in the
  container). A `401` re-reads that file once and retries.
- `retryAfterSeconds` (integer, 60–172800) is honoured by the backend: the
  item goes back to `pending` with `subtitle_retry_at = now + retry` and the
  tracks of the result are kept. Without it the reported state is final.
- Every track `path` must be inside `LIBRARY_DIR` (`/library`). Backend and
  worker mount `MEDIA_ROOT` at the same path, so the paths are identical on
  both sides.
- `source` is one of `sidecar`, `opensubtitles`, `subdl`, `translated`,
  `generated`.

## Configuration

| Variable | Default | Meaning |
| -------- | ------- | ------- |
| `BACKEND_URL` | `http://backend:8080` | backend base URL |
| `WORKER_TOKEN` | *(empty)* | token; empty = read the token file |
| `WORKER_TOKEN_FILE` | `/data/worker.token` | token file the backend writes |
| `SUBTITLE_LANGUAGES` | `es` | fallback when a job omits `languages` |
| `WORKER_POLL_SECONDS` | `10` | idle poll interval |
| `LIBRARY_DIR` | `/library` | root every track path must stay inside |
| `STATE_DIR` | `/state` | quota/login file, download cache, VAD cache, sync scratch (Docker volume) |
| `SUBTITLE_SYNC` | `auto` | `auto` = validate+sync downloads, `off` = plain T11 |
| `SUBTITLE_MIN_SCORE` | `0.30` | f1 threshold of the speech/cue metric |
| `SUBTITLE_MAX_CANDIDATES` | `3` | downloads one job may spend |
| `SUBTITLE_SYNC_TIMEOUT_SECONDS` | `900` | limit for one alass/ffsubsync run (and one audio decode) |
| `VAD_AGGRESSIVENESS` | `2` | webrtcvad strictness, `0`–`3` |
| `ALASS_SPLIT_PENALTY` | `30` | alass `--split-penalty`, `0`–`1000` (its own default of `7` moved cues, L38) |
| `SUBTITLE_MAX_MOVED_FRACTION` | `0.005` | share of cues a sync tool may move independently before its variant is rejected, `0`–`1` |
| `OPENSUBTITLES_API_KEY` | *(empty)* | api key from opensubtitles.com/consumers |
| `OPENSUBTITLES_USERNAME` | *(empty)* | account user name |
| `OPENSUBTITLES_PASSWORD` | *(empty)* | account password |
| `OPENSUBTITLES_BASE_URL` | `https://api.opensubtitles.com/api/v1` | API base, overridden by tests |
| `SUBDL_API_KEY` | *(empty)* | reserved; subdl is not implemented yet |
| `TRANSLATION_ENGINE` | `local` | `local` \| `ollama` \| `openai-compatible` \| `off` |
| `TRANSLATION_MODEL` | *(empty)* | model name of the chat engines (e.g. `llama3.1:8b`) |
| `TRANSLATION_BATCH_SIZE` | `0` | cues per engine call; `0` = engine default (16 local, 40 chat), max 200 |
| `TRANSLATION_THREADS` | `0` | CTranslate2 threads; `0` = automatic, max 64 |
| `TRANSLATION_MAX_SECONDS` | `900` | one job stops translating after this long |
| `TRANSLATION_MODELS_DIR` | `/opt/models` | where the converted OPUS-MT models live |
| `TRANSCRIPTION` | `on` | `on` = register the `generate` stage, `off` = remove it |
| `TRANSCRIPTION_DEVICE` | `auto` | `auto` (CUDA when visible) \| `cpu` \| `cuda` |
| `TRANSCRIPTION_MODEL` | `auto` | `auto` \| `tiny` \| `base` \| `small` \| `medium` \| `large-v3` |
| `TRANSCRIPTION_LANGUAGE` | `auto` | source language of the film, or `auto` to detect |
| `TRANSCRIPTION_MAX_SECONDS` | `7200` | one transcription job stops after this long |
| `TRANSCRIPTION_YIELD` | `wait` | `wait` = defer GPU transcription while Jellyfin transcodes, `off` = run anyway |
| `OLLAMA_BASE_URL` | `http://ollama:11434` | Ollama host; the client uses `${OLLAMA_BASE_URL}/v1` |
| `OPENAI_BASE_URL` | *(empty)* | OpenAI-compatible endpoint (usually ends in `/v1`) |
| `OPENAI_API_KEY` | *(empty)* | key for that endpoint; may be empty for a local server |

`TRANSLATION_PAIRS` is a **build** argument (see above), not a runtime variable.

## Layout

```
cinema_worker/
  __main__.py            poll loop, logging, signals, stage registration
  config.py              environment → Config (and language normalisation)
  client.py              HTTP client for the three internal routes (typed errors)
  pipeline.py            stage runner, StageOutcome/Track/JobResult, selection
  sidecar.py             the `sidecar` stage (subtitle files next to the video)
  moviehash.py           the OpenSubtitles 64-bit file hash
  opensubtitles.py       API client: login/token cache, search, download, quota
  opensubtitles_stage.py the `opensubtitles` stage (search order, one at a time)
  ranking.py             pure candidate ranking
  subtitle_text.py       decode ladder, validation, newline normalisation
  vad.py                 ffmpeg → 16 kHz PCM → webrtcvad speech timeline (cached)
  scoring.py             pure cue-vs-speech metric, lag estimate, accept rule, moved-cue guard
  syncers.py             alass/ffsubsync subprocess wrappers, SRT shift/stretch
  sync_validator.py      the per-candidate verdict (as-is / alass / ffsubsync)
  synctool.py            calibration CLI (`python -m cinema_worker.synctool`)
  translate_tool.py      translation CLI (`python -m cinema_worker.translate_tool`)
  translation/
    base.py              the `Translator` protocol and its four typed errors
    cues.py              SRT round-trip, cue text rules, guards, stats (pure)
    local.py             OPUS-MT on CTranslate2: discovery, pivot, batching
    chat.py              one OpenAI-compatible client (Ollama, OpenAI, …)
    factory.py           `TRANSLATION_ENGINE` → an engine (or none)
    stage.py             the `translate` pipeline stage
    smoke.py             build smoke test (loads every model, translates one line)
  state.py               atomic writes, state file, download cache
tools/                   `build_translation_models.py` (build-stage converter)
tests/                   unittest suite + fake backend, fake OpenSubtitles,
                         fake chat server, fake ctranslate2/sentencepiece
```

`pipeline.Pipeline` takes a list of stages; each stage exposes `name`,
`state` (the progress state it reports) and `run(job, wanted)` returning
tracks or a `StageOutcome` (tracks plus an optional retry). The
`opensubtitles` stage additionally takes a `verdict_provider` (the
`SyncValidator`) and a `reporter` (the backend progress call, used to report
`syncing`); `translate` takes the engine built by
`translation.factory.build_translator(config)`, the `reporter` (for
`translating`) and `TRANSLATION_MAX_SECONDS`; `generate` takes the transcriber
built by `transcribe.resolve_capability`, the same translator, the backend's
`transcode_active` probe and `TRANSCRIPTION_MAX_SECONDS`.

## Tests

Stdlib `unittest` only (no pytest), from `worker/`:

```bash
python -m unittest discover -s tests -v
```

The client and stage tests start a fake backend **and** a fake OpenSubtitles
server with `http.server` on ephemeral ports, so headers, status codes, the
token-refresh path, `429`/`406` handling and the download cache are exercised
over real sockets. Tests keep scratch state in system temp directories, never
in the repository.

In the container the suite runs as part of the image build
(`docker compose build worker`), and can be re-run on the built image:

```bash
python -m unittest discover -s tests -v     # on the host: tests needing
                                           # webrtcvad/ffmpeg skip cleanly
docker compose run --rm worker python -m unittest discover -s tests -v
```

The sync metric is pure Python (bit-packed frames, no numpy), so its table
tests run everywhere; only the `webrtcvad` integration test skips on a host
without the extension.

The translation suite runs on the host too: the local engine's two libraries are
injected (`translator_factory`/`sentencepiece_factory`), the chat engine talks to
a fake `http.server` over a real socket, and the stage/CLI use one fake
`Translator`. Only `test_translation_image.py` — the real OPUS-MT model — skips
outside the image, where the build already ran the same check
(`python -m cinema_worker.translation.smoke`).

## Docker

```bash
docker compose build worker     # runs the unit tests in the image build
docker compose up -d backend worker
docker compose logs -f worker
```

The image is `python:3.12-slim` plus the sync toolchain:

| Tool | How | Version |
| ---- | --- | ------- |
| `ffmpeg` | apt (`--no-install-recommends`, lists removed) | Debian's (7.1.5 on trixie) |
| `alass` | pinned upstream release binary (sha256 verified) | alass-cli 2.0.0 |
| `ffs` / `ffsubsync` | `requirements.txt` | ffsubsync 0.5.1 |
| `webrtcvad` | `webrtcvad-wheels` (the original cannot build on 3.12) | 2.0.14.post1 |
| `numpy` | `requirements.txt` (pulled by ffsubsync) | 2.5.5 |
| `ctranslate2` | `requirements-translation.txt` (runtime) | 4.9.1 |
| `sentencepiece` | `requirements-translation.txt` (runtime) | 0.2.3 |
| OPUS-MT models | build stage, `ct2-transformers-converter` int8 | 82 MB per pair |
| `torch` (CPU) + `transformers` | **build stage only** — never in the image | 2.9.1 / 4.57.6 |

The build smoke-checks every binary (`ffmpeg -version`, `alass --version`,
`ffs --version`, `import webrtcvad, numpy, ctranslate2, sentencepiece`,
`synctool --help`, `translate_tool --help`, `translate_tool pairs`) and then
translates one sentence with **every converted model**
(`python -m cinema_worker.translation.smoke`, `en-es`: `Hello, how are you?` →
`Hola, ¿cómo estás?`) before it runs the unit tests, so a moved upstream
release, a broken base image or a model that converts but does not load fails
the build instead of a live job.

Final image: **906 MB** (661 MB in T12; +245 MB for the CTranslate2 runtime and
the en-es model). Each extra `TRANSLATION_PAIRS` entry adds ~82 MB.

The process runs as uid/gid `1000` (`PUID`/`PGID` build args), so files written
next to the media are owned like the media itself. No ports are published.
`DATA_ROOT` is mounted read-only (token file); `MEDIA_ROOT` is mounted at
`/library`; `worker-state` is mounted at `/state`.
