# Cinema — Search every title variant so more indexers show up

Release search stops at the first query that returns results, so a second
indexer (Pirate Bay) never contributes. Branch `feat/multi-term-search`.
Workers read this file until `## Log`, plus `AGENTS.md` and
`docs/ARCHITECTURE.md`. Builds on `odd/tasks/advanced-download.md`.

## Specs

- **S1 — More release sources.** "agregue pirate bay y igual veo las misma
  releasse puede ser q se compartan entre YTS y pirate bay las mismas?"
- **S2 — Strict text matches.** "Estricto (recomendado)" — a result found by a
  text search only counts when its name carries the movie's year (±1); results
  found by IMDb id keep today's rules.

## Tasks

| ID | Specs | Route | Status | Commit |
| --- | --- | --- | --- | --- |
| T1 | S1, S2 | Indexer search runs the IMDb-id query plus text queries (TMDB title, original title, English title), merges and dedupes by info hash, strict year rule for text-only hits; picker shows the indexer of each release | done | — |

## Log

- **L1** — User (verbatim): "para agregar otra fuente de descarga aparte de
  YTS como era?" then "seguro no hay reiniciar nada? agregue pirate bay y
  igual veo las misma releasse puede ser q se compartan entre YTS y pirate bay
  las mismas?" then "y esto pasa solo por pirate bay? que otro proveedor
  utilzia id de IMDb?" then chose "Estricto (recomendado)".
- **L2** — Evidence (live Prowlarr, movie tmdb 51608 "El hombre sin pasado" /
  "The Man from Nowhere" / 아저씨, tt1527788): `imdbid:tt1527788` → 2 results
  (YTS only); `tmdbid:51608` → 0; Spanish title → 3 (all The Pirate Bay,
  Spanish dubs); original title 아저씨 → 42 (The Pirate Bay). Cause:
  `backend/src/indexer.ts` search loop breaks at the first term that returns
  results. Prowlarr's definitions (660, `/api/v1/indexer/schema`): only YTS and
  RuTor are public torrent indexers with `imdbId` movie search; 83 public ones
  (1337x, The Pirate Bay, LimeTorrents, Nyaa, Knaben, TorrentDownload,
  KickassTorrents…) are text-only. Indexers need no restart; Cinema's own search
  cache lives 2 min.
- **L3** — T1 implemented. `indexer.search` now runs every term (id terms +
  one text term per distinct title variant) as its own Prowlarr request, at
  most 4 in flight, results kept in term order so the merge is deterministic;
  `IndexerQuery.altTitles` carries the variants (sanitized, deduped
  case-insensitively, empties skipped by `sanitizeTitle`). The route builds
  them in `searchQueryFor(tmdb, tmdbId, movie)` from `originalTitle` plus a new
  cached `tmdb.englishTitle(id)` (`/movie/{id}?language=en-US`, used only on
  the search path; a failure or a missing English title just drops the term).
  Merge: one candidate per lowercase info hash (an id-term copy wins, else the
  higher seeders), hash-less ones by indexer + title. S2: a text-only hit must
  carry the movie year ±1, and a text hit without a year is dropped; id-term
  hits keep the old `matchesRequest` rules and a Prowlarr tmdb/imdb id mismatch
  still drops the candidate whatever set returned it. Resilience: a failing
  term is tolerated, an every-term failure still throws the same `IndexerError`
  (502/503 unchanged). Cache key = the terms (so the variants) + the request
  identity + `includeRejected`, 2 min TTL. Picker: `ReleaseOption.indexer`
  (name only) rendered as a muted `reltag` pill; nothing else leaves the
  server.
- **L4** — Verification. backend 632 passed / 2 skipped, web 351 passed, both
  typechecks and the web build clean. Differential check against HEAD's
  `backend/src` (scratch copy run with `tsx`): for a fixture where only the id
  term answers, old vs new candidates are byte-identical (3/3, same order), so
  the id-only flows (`request`, availability, T8 upgrade, releases) keep their
  behaviour. Live Prowlarr behaviour (The Pirate Bay really answering the
  Spanish / Korean / English titles for tmdb 51608) is checked by the parent
  afterwards; nothing here touches Prowlarr itself.
- **L5** — Left for the parent on purpose: `backend/src/downloads.ts` (the
  retry/fallback chain) still searches with `title` only — it is outside T1's
  edit surfaces; the id terms cover it and `altTitles` is optional.
