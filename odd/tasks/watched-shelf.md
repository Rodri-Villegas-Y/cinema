# Watched shelf view

Vista `/watched` con las películas marcadas como vistas: estantería agrupada por
década de estreno (casete en el tema Videoclub, fotograma de film en Classic),
fila de KPIs arriba (total/horas, género más visto, director más visto, actor más
visto) y carátula en grande al pinchar una pieza. Diseño aprobado en
`design/watched-view/` (01-estanteria-casete.html, 04-estanteria-film.html).

## Specs

- **S1** — «falta una vista que muestra la pelis que he visto» · «y q me muestre KPI de genero mas visto».
- **S2** — «el marcado de watched no necesariamente es del dia q se vio porque se marcan pelis antiguas q alguna vez vi».
- **S3** — «me gusta mas la estanteria pero deberia ser para theme video club y cinema default, en cada tema usar casete y film, que al pinchar me muestren en grande la caratula igual agregrear los KPI arriba segun theme genero, director, actor».
- **S4** — «el mas visto no se refiere a q vi una peli n veces si no del total de pelis nose sale el actor x mas veces» · «Marcada como vista quitar esto no es necesario cuando se marco no es lo real a cuando se vio realmente».
- **S5** — «implementar en una nueva rama, si bn al mockup es un alcance se debe respetar los font y design del theme vale».
- **S6** — «ni cerca con el prototipo, [Image #1] los anios deben ser horizontales se pusiste a inventar como loco , si son muchas pelis hacia la derecha usar carrusel, es por mes y anio como salia no veo el KPI etc».
- **S7** — «anio y mes es la fecha de release de las pelis de cuando le puse watched, cada fila ej: diciembre 2026, noviembre 2026 las primeras pelis de cada mes es por rate de nota que tiene. el cast [Image #2]  debe ser como el detalle [Image #3] . que no tengan el tag de watched en la caratula si la vista ya se q es de watched».
- **S8** (reemplaza mes y nota de S6/S7) — «quitar esta franga [Image #1] , mejor que cada fila sea por anio y el orden es por fecha de release y no por rate como estaban, que solo se vea la caratula  [Image #2] sin ese footer al pinchar ya veo detalle, que no carge todo de una que cargue el anio actual y al hacer scroll hacia abajo va cargando seria mejor estrategia?».
- **S9** (reemplaza casete/fotograma de S3) — «[Image #1] quitar el `watched film` texto, el rate se asi ★ xx / 10 quitar el `TMDB`, agregar Título original: xxx, el director igual debe ser linkeable quitar el btn remove from watched, y el btn close ya que esta el btn en la ezquina del modal, y falta la sinopsis tambien, quitar los bordes [Image #2] solo la imagen ej [Image #3]».
- **S10** — «en el director tiene el tied with eso es que ambos directores estan en 10 pelis? quita esto [Image #1] y quita igual el main cast del modal de watched creoq es redundante si quiero ver el cast pincho go to movie y alli lo veo y con esto estamos haces merge a main y crea tag» ([Image #1]: el subtítulo «795 seen · 1565 h of cinema»).

## Contrato

### Backend

`GET /api/library/watched/overview` (bajo `requireAuth`, misma sesión que `/api/library/watched`)
responde `200`:

```json
{
  "total": 50,
  "withMeta": 50,
  "minutes": 6386,
  "genres":    [{ "name": "Drama", "count": 23 }],
  "directors": [{ "name": "Denis Villeneuve", "count": 3 }],
  "actors":    [{ "name": "Ricardo Darín", "count": 2 }],
  "films": [{
    "tmdbId": 496243, "releaseDate": "2019-05-30", "title": "Parasite", "year": 2019, "runtime": 132,
    "genres": ["Thriller", "Drama", "Comedy"], "country": "KR",
    "rating": 8.5, "posterPath": "/x.jpg",
    "directors": ["Bong Joon-ho"], "cast": ["Song Kang-ho", "…"]
  }]
}
```

- `total` = cantidad de ids marcados; `withMeta` = películas que entraron en el
  payload (tenían metadata, de caché o de TMDB); `minutes` = suma de `runtime`
  de las incluidas.
- **Conteo (S4)**: por película distinta. Cada género suma 1 una vez por peli;
  cada director 1; cada miembro del reparto facturado (`TmdbMovieDetails.cast`,
  tope `MAIN_CAST_LIMIT`) 1 por peli. No hay re-vences ni orden.
- `genres`, `directors` y `actors`: ordenados por `count` desc y luego por
  `name` asc (localeCompare). Los empates quedan visibles en la lista: la UI
  nombra el empate, no esconde un ganador.
- `films`: ordenado por `year` desc (sin año al final) y luego `title` asc.
- `country` = primer `origin_country` de TMDB (o `null`); `rating` = `voteAverage`
  (o `null` si es 0).
- **Caché persistente**: migración nueva al final de `MIGRATIONS` (`backend/src/db.ts`)
  con la tabla `movie_meta(tmdb_id INTEGER PRIMARY KEY, title TEXT NOT NULL,
  year INTEGER, runtime INTEGER, genres TEXT NOT NULL, directors TEXT NOT NULL,
  cast_names TEXT NOT NULL, country TEXT, rating REAL, poster_path TEXT,
  fetched_at INTEGER NOT NULL)`. TTL 30 días (reloj inyectable para tests).
- Metadata faltante o vencida: se completa con `tmdb.movieDetails(tmdbId)`, con
  concurrencia acotada (4), y se guarda. Si TMDB falla se usa la fila vencida si
  existe; si no existe, esa película se omite de `films` y de los conteos pero
  el endpoint responde `200` igual.
- `originCountry` se agrega al mapeo de detalles de `backend/src/tmdb.ts`
  (campo nuevo, aditivo).

### Web

- Ruta `watched` → `/watched` en `web/src/lib/routes.ts`, `case 'watched'` en
  `App.tsx` y botón `Watched` en `TopBar.tsx` (después de Library).
- `api.watchedOverview()` → `GET /api/library/watched/overview`.
- Pantalla: cabecera, 4 KPIs (total · horas, género, director y actor más
  vistos) y una estantería horizontal por año de estreno (descendente),
  con el estreno más reciente primero (S8); sólo carátulas, y los años más
  viejos se dibujan al bajar,
  en una sola línea; si no entra, carrusel con flechas (S6).
- La fecha de marcado no se usa ni se muestra (S4). La pieza no lleva el pill
  `Watched`; el lightbox usa `MainCast` con `GET /api/catalog/movie/:id` (S7).
- Migración 21: `movie_meta.release_date`; vence las filas previas para que el
  siguiente overview las complete.
- Lightbox (`<dialog>` nativo) al pinchar una pieza: carátula grande, título,
  año/duración/país/nota, chips de género, director, reparto principal y acciones
  (Ir a la ficha, Quitar de vistas).
- Temas: un solo DOM con las dos variantes renderizadas (precedente
  `LibraryScreen`); `themes.css`/`vhs.css` deciden con `[data-theme='videoclub']`.
  Variante Classic = fotograma de film; Videoclub = casete. Se reutilizan los
  tokens, fuentes y clases existentes de cada tema; sin colores ni tipografías
  nuevas (S5).

## Tasks

| ID | Specs | Route | Commit |
| --- | --- | --- | --- |
| T0 | S1, S3, S5 | diseño + doc (`design/watched-view/`, este documento) | 1593f70 |
| T1 | S1, S2, S4 | backend: migración `movie_meta`, caché de metadata y `GET /api/library/watched/overview` | 73e2a2a |
| T2 | S1, S3, S5 | web: ruta `/watched`, navegación, pantalla con KPIs, estantería por década y lightbox en ambos temas | 76f3fa4 + 645ade7 |
| T3 | S1, S5 | verificación: suites de backend y web, typecheck, build, consistencia de diseño | 0c6298f + cierre |
| T4 | S6 | web + backend: estantes por mes y año, carrusel, choque de la clase `.watched` y verificación visual | 70b9dae |
| T5 | S7 | web + backend: estantes por mes de estreno, orden por nota, reparto con fotos y sin pill | 8294fa4 |
| T6 | S8 | web: filas por año, orden por estreno, sólo carátula, sin estante de madera, años al hacer scroll | 36ce1f7 |
| T7 | S9 | web: pieza = sólo el póster; lightbox con título original, sinopsis, director con enlace y un único cierre | 40add2e |
| T8 | S10 | web: sin subtítulo ni reparto en el lightbox; merge y `v2.3` | este commit |

## Log

- L1 (user, verbatim): «falta una vista que muestra la pelis que he visto, la duda es como visualizarlo que se entretenido algun sugencias? y q me muestre KPI de genero mas visto nose dame idea»
- L2 (user, verbatim): «genera mockup de las 3 y asi puedo eligir, el marcado de watched no necesariamente es del dia q se vio porque se marcan pelis antiguas q alguna vez vi»
- L3 (user, verbatim): «me gusta mas la estanteria pero deberia ser para theme video club y cinema default, en cada tema usar casete y film, que al pinchar me muestren en grande la caratula igual agregrear los KPI arriba segun theme genero, director, actor»
- L4 (user, verbatim): «1. ok 2. osea el mas visto no se refiere a q vi una peli n veces si no del total de pelis nose sale el actor x mas veces es parte del KPI es la pregunta? Marcada como vista quitar esto no es necesario cuando se marco no es lo real a cuando se vio realmente»
- L5 (user, verbatim): «implementar en una nueva rama, si bn al mockup es un alcance se debe respetar los font y design del theme vale»
- L7 (decision): contrato congelado en `## Contrato` (endpoint, forma del JSON, conteo y caché). Backend y web se implementan en paralelo con superficies disjuntas (`backend/**` y `web/**`).
- L6 (decision): el diseño aprobado es la estantería; `02-heatmap.html` y `03-filmoteca-kpis.html` quedan como alternativas descartadas y no se implementan. "Más visto" = cantidad de películas marcadas distintas en las que aparece la persona (director / reparto principal), no re-vences. La fecha de marcado no se muestra en la UI.
- L8 (evidence): verificación completa del 2026-12-31 en la raíz: `npm test --workspace backend` (33 files, 850 passed, 2 skipped), `npm run typecheck --workspace backend`, `npm test --workspace web` (39 files, 583 passed), `npm run typecheck --workspace web`, `npm run build --workspace web` (102 modules, sólo warning de chunk size). Todo exit 0.
- L9 (evidence): review nativo `lineage review-420c0295c9064b5a` sobre `1593f70..HEAD` con lentes risk/resilience/reliability: `approved`, autoridad quemada. Hallazgos sólo informativos (no bloqueantes): R1-001 y R3-001 y R4-002 (sin caché negativa: los ids que TMDB no resuelve se reintentan en cada request), R4-001 (latencia del overview frío crece con la cantidad de ids sin cachear), R4-003 (`catch` traga errores de `meta.put`), R4-004 (estado vacío engañoso cuando `total > 0` y `withMeta = 0`), R3-002 (interacción del lightbox sin test ejecutable), R4-004 sugerencia de refresco por evento live.
- L10 (evidence): verificador independiente `gentle-ai-verify` sobre `73e2a2a`: S1/S2/S4 cumplidos; no ejecutó tests (faltan los helpers del entorno), los corrió el padre (L8). Sugirió un caso de director repetido dentro de una película en `watched-overview.test.ts`.
- L11 (user, verbatim): «ni cerca con el prototipo, [Image #1] los anios deben ser horizontales se pusiste a inventar como loco , si son muchas pelis hacia la derecha usar carrusel, es por mes y anio como salia no veo el KPI etc»
- L12 (finding): la raíz de la pantalla usaba la clase `watched`, la misma del pill del póster; en Videoclub eso la pintaba de amarillo, la rotaba y la ponía en `inline-flex`. Los tests SSR no lo veían y nadie había abierto la pantalla. `web/test/watched.browser.html?theme=videoclub|classic` monta la pantalla real con datos de ejemplo para mirarla.
- L13 (decision): se revierte la agrupación por década (nadie la pidió); vuelve mes y año, como el prototipo original.
- L14 (user, verbatim): «[Image #1] anio y mes es la fecha de release de las pelis de cuando le puse watched, cada fila ej: diciembre 2026, noviembre 2026 las primeras pelis de cada mes es por rate de nota que tiene. el cast [Image #2]  debe ser como el detalle [Image #3] . que no tengan el tag de watched en la caratula si la vista ya se q es de watched»
- L15 (finding): agrupar por mes de marcado (T4) era inútil con datos reales: 793 de 794 pelis cayeron en diciembre 2026.
- L16 (user, verbatim): «quitar esta franga [Image #1] , mejor que cada fila sea por anio y el orden es por fecha de release y no por rate como estaban, que solo se vea la caratula  [Image #2] sin ese footer al pinchar ya veo detalle, que no carge todo de una que cargue el anio actual y al hacer scroll hacia abajo va cargando seria mejor estrategia?»
- L17 (decision): la carga progresiva es del dibujo, no de la API: la respuesta sale del caché local y los KPIs necesitan todas las pelis.
- L18 (user, verbatim): «[Image #1] quitar el `watched film` texto, el rate se asi ★ xx / 10 quitar el `TMDB`, agregar Título original: xxx, el director igual debe ser linkeable quitar el btn remove from watched, y el btn close ya que esta el btn en la ezquina del modal, y falta la sinopsis tambien, quitar los bordes [Image #2] solo la imagen ej [Image #3]»
- L19 (user, verbatim): «en el director tiene el tied with eso es que ambos directores estan en 10 pelis? quita esto [Image #1] y quita igual el main cast del modal de watched creoq es redundante si quiero ver el cast pincho go to movie y alli lo veo y con esto estamos haces merge a main y crea tag»
