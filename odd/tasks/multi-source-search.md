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
- **L6** — Live check after deploy (parent, tmdb 51608 and tmdb 603): The Pirate
  Bay results now appear next to YTS (51608: 2 YTS + 2 TPB Spanish dubs, 11 s
  first search, 0 s cached). Two problems found: (1) text-only hits can be a
  different movie with a similar title and the same year in the name — for
  tmdb 603 (The Matrix) "The Matrix Reloaded (1999)" and "The Matrix
  Revolutions (1999)" were listed; the year rule (S2) cannot tell them apart;
  (2) the automatic recommendation for The Matrix moved from the YTS BRRip to
  a 7.6 GB "YT WEB-DL ... PiRaTeS" text-only hit, i.e. adding a text indexer
  changed what a normal Download fetches. Decisions for the correction:
  text-only hits must also match one of the title variants (normalized equality
  of the parsed title); the automatic pick (request flow, availability hint,
  fallback chain, upgrade search) prefers candidates found by an id term and
  falls back to text-only candidates only when no id-term candidate exists;
  Advanced download (releases listing) shows everything. The fallback chain in
  `backend/src/downloads.ts` must search with the same variants.
- **L7** — Correction round for L6 (T1 stays done). `strictTextMatch` now also
  requires the parsed release title to equal one of the query's title variants
  after normalisation (`normalizeTitleForMatch`: NFD, diacritics stripped,
  lowercased, every non letter/digit run → one space so Hangul/CJK survive,
  trimmed) or to equal it once a leading article (`the`, `el`, `la`, `los`,
  `las`, `le`, `les`, `un`, `una`) is dropped on both sides; id-term hits keep
  exactly the old rules. Candidates carry `found: 'id' | 'text'` (a hash found
  by both counts as `id`, the merge already preferred the id copy); the field is
  internal — the route DTOs enumerate their fields, so nothing new leaves the
  server and `/releases` keeps its exact payload. New `autoPickPool` +
  `pickAutoRelease` in `indexer.ts` are the single pick rule: the id-found
  candidates when at least one is eligible (not always-rejected), every
  candidate otherwise. Used by the request flow, the availability hint (which
  now counts that pool, so the hint says what a Download could fetch), the
  releases listing's `recommended`, `pickUpgrade` and the download fallback
  chain (media retry `pickAutoRelease`, upgrade `pickUpgrade`). The query
  builder moved from the route into `indexer.ts` (`searchQueryFor`) and
  `DownloadsOptions.tmdb` lets the fallback chain build the same terms, so a
  retry searches the variants too. Evidence: backend 653 passed / 2 skipped
  (+21 tests: matrix sequels dropped, accents/case/punctuation/article/Hangul
  and the three variants, id hit without title match kept, `found` marking, the
  pick preference in indexer/route/upgrade/fallback, and the fallback query
  carrying `altTitles`), web 351, both typechecks and the web build clean. RED
  observed by running the new tests against HEAD's `backend/src` (18 failures,
  including the deliberately updated "rejects an unsafe release" assertion
  which now expects the variants). Differential check against HEAD's
  `backend/src` (scratch copy run with `tsx`) for an id-only fixture: identical
  candidates, identical pick and identical `/releases` listing. One existing
  assertion changed on purpose: "still searches when the English-title lookup
  fails" now uses a Korean-named text hit, because an English-named release
  cannot prove itself when TMDB's English title is unknown. Left for the
  parent: `backend/src/index.ts` is outside this round's edit surfaces, so the
  production `createDownloads({...})` still gets no `tmdb` — one line (`tmdb,`)
  wires the shared builder into the live fallback chain; until then a retry
  searches the item's stored facts (localized title + ids) exactly as before.
- **L8** — Parent approved option 1 of the worker's open question: wired
  `tmdb` into `createDownloads` in `backend/src/index.ts` (one line), so the
  production fallback chain searches the same title variants.
- **L9** — Independent verify of `a421c7e..a960759` (risk item 3): S1 and S2
  met, no regression for id-only movies (candidates, pick, availability and
  releases payload identical to `c0d1030`), pick rule and fallback chain
  verified, no magnet, download url or api key in any response, suites green
  (backend 653 / web 351). Live on the deployed backend: tmdb 603 lists YTS +
  The Pirate Bay, no Matrix Reloaded/Revolutions, recommended = YTS 1080p
  BRRip; tmdb 51608 lists YTS + The Pirate Bay. Advisories: each search costs
  one extra cached TMDB call and up to 3 extra Prowlarr requests (first search
  of a movie takes ~11-13 s, cached repeats are instant); the 20-row cap can
  hide lower-ranked text-only rows. Extra tests proposed by the verifier
  (route-level sequel and leak checks, retry without `tmdb`, no-ids text hit)
  were not added.
