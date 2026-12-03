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
| T1 | S1, S2 | Indexer search runs the IMDb-id query plus text queries (TMDB title, original title, English title), merges and dedupes by info hash, strict year rule for text-only hits; picker shows the indexer of each release | in progress | — |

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
