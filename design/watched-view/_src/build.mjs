// Generates the three "watched view" artboards from one dataset so every
// direction shows the same numbers. Run: node design/watched-view/_src/build.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const OUT = resolve(HERE, '..');

/* ------------------------------------------------------------------ data */
// [title, year, runtimeMin, country, genres, tmdbRating, markedAt]
const RAW = [
  ['Parasite', 2019, 132, 'KR', ['Thriller', 'Drama', 'Comedy'], 8.5, '2025-03-02', 'Bong Joon-ho', 'Song Kang-ho'],
  ['Oldboy', 2003, 120, 'KR', ['Thriller', 'Mystery', 'Action'], 8.3, '2025-03-03', 'Park Chan-wook', 'Choi Min-sik'],
  ['Memories of Murder', 2003, 131, 'KR', ['Crime', 'Thriller'], 8.1, '2025-03-05', 'Bong Joon-ho', 'Song Kang-ho'],
  ['Decision to Leave', 2022, 138, 'KR', ['Mystery', 'Thriller', 'Romance'], 7.3, '2025-03-08', 'Park Chan-wook', 'Tang Wei'],
  ['The Handmaiden', 2016, 145, 'KR', ['Thriller', 'Romance'], 8.1, '2025-03-09', 'Park Chan-wook', 'Kim Min-hee'],
  ['Spirited Away', 2001, 125, 'JP', ['Animation', 'Family', 'Fantasy'], 8.5, '2025-03-12', 'Hayao Miyazaki', 'Rumi Hiiragi'],
  ['Seven Samurai', 1954, 207, 'JP', ['Action', 'Adventure'], 8.6, '2025-03-14', 'Akira Kurosawa', 'Toshiro Mifune'],
  ['Perfect Blue', 1997, 81, 'JP', ['Animation', 'Thriller'], 8.0, '2025-03-15', 'Satoshi Kon', 'Junko Iwao'],
  ['Drive My Car', 2021, 179, 'JP', ['Drama', 'Romance'], 7.6, '2025-03-19', 'Ryusuke Hamaguchi', 'Hidetoshi Nishijima'],
  ['In the Mood for Love', 2000, 98, 'HK', ['Romance', 'Drama'], 8.1, '2025-04-01', 'Wong Kar-wai', 'Tony Leung'],
  ['Chungking Express', 1994, 102, 'HK', ['Romance', 'Comedy'], 8.0, '2025-04-02', 'Wong Kar-wai', 'Tony Leung'],
  ['Amélie', 2001, 122, 'FR', ['Romance', 'Comedy'], 7.9, '2025-04-06', 'Jean-Pierre Jeunet', 'Audrey Tautou'],
  ['La Haine', 1995, 98, 'FR', ['Crime', 'Thriller'], 8.0, '2025-04-07', 'Mathieu Kassovitz', 'Vincent Cassel'],
  ['The Intouchables', 2011, 112, 'FR', ['Drama', 'Comedy'], 8.5, '2025-04-13', 'Olivier Nakache', 'François Cluzet'],
  ['Blade Runner', 1982, 117, 'US', ['Sci-Fi', 'Thriller'], 7.9, '2025-05-04', 'Ridley Scott', 'Harrison Ford'],
  ['Blade Runner 2049', 2017, 164, 'US', ['Sci-Fi', 'Drama'], 7.6, '2025-05-05', 'Denis Villeneuve', 'Ryan Gosling'],
  ['Arrival', 2016, 116, 'US', ['Sci-Fi', 'Drama', 'Mystery'], 7.9, '2025-05-11', 'Denis Villeneuve', 'Amy Adams'],
  ['The Thing', 1982, 109, 'US', ['Horror', 'Sci-Fi', 'Mystery'], 8.2, '2025-05-18', 'John Carpenter', 'Kurt Russell'],
  ['Alien', 1979, 117, 'GB', ['Horror', 'Sci-Fi'], 8.1, '2025-05-25', 'Ridley Scott', 'Sigourney Weaver'],
  ['Mulholland Drive', 2001, 147, 'US', ['Mystery', 'Thriller', 'Drama'], 7.9, '2025-06-01', 'David Lynch', 'Naomi Watts'],
  ['Pulp Fiction', 1994, 154, 'US', ['Crime', 'Thriller'], 8.5, '2025-06-08', 'Quentin Tarantino', 'John Travolta'],
  ['The Godfather', 1972, 175, 'US', ['Crime', 'Drama'], 8.7, '2025-06-15', 'Francis Ford Coppola', 'Marlon Brando'],
  ['Apocalypse Now', 1979, 147, 'US', ['Drama', 'War'], 8.4, '2025-06-22', 'Francis Ford Coppola', 'Martin Sheen'],
  ['Stalker', 1979, 162, 'SU', ['Sci-Fi', 'Drama'], 8.1, '2025-07-06', 'Andrei Tarkovsky', 'Alexander Kaidanovsky'],
  ['Solaris', 1972, 167, 'SU', ['Sci-Fi', 'Drama'], 8.0, '2025-07-13', 'Andrei Tarkovsky', 'Donatas Banionis'],
  ['Come and See', 1985, 142, 'SU', ['War', 'History'], 8.4, '2025-07-20', 'Elem Klimov', 'Aleksei Kravchenko'],
  ['City of God', 2002, 130, 'BR', ['Crime', 'Drama'], 8.6, '2025-08-03', 'Fernando Meirelles', 'Alexandre Rodrigues'],
  ['Y tu mamá también', 2001, 106, 'MX', ['Romance', 'Comedy'], 7.6, '2025-08-10', 'Alfonso Cuarón', 'Gael García Bernal'],
  ['El secreto de sus ojos', 2009, 129, 'AR', ['Crime', 'Mystery'], 8.1, '2025-08-17', 'Juan José Campanella', 'Ricardo Darín'],
  ['Relatos salvajes', 2014, 122, 'AR', ['Comedy', 'Drama', 'Thriller'], 8.0, '2025-08-24', 'Damián Szifron', 'Ricardo Darín'],
  ["Pan's Labyrinth", 2006, 118, 'ES', ['Fantasy', 'Drama', 'War'], 8.2, '2025-09-07', 'Guillermo del Toro', 'Ivana Baquero'],
  ['All About My Mother', 1999, 101, 'ES', ['Comedy', 'Drama'], 7.9, '2025-09-14', 'Pedro Almodóvar', 'Cecilia Roth'],
  ['Mad Max: Fury Road', 2015, 120, 'AU', ['Action', 'Adventure', 'Sci-Fi'], 7.6, '2025-10-05', 'George Miller', 'Tom Hardy'],
  ['The Lighthouse', 2019, 109, 'US', ['Horror', 'Mystery'], 7.4, '2025-10-12', 'Robert Eggers', 'Robert Pattinson'],
  ['Whiplash', 2014, 106, 'US', ['Drama', 'Music'], 8.5, '2025-10-19', 'Damien Chazelle', 'Miles Teller'],
  ['Dune', 2021, 155, 'US', ['Sci-Fi', 'Adventure'], 7.8, '2025-11-02', 'Denis Villeneuve', 'Timothée Chalamet'],
  ['Everything Everywhere All at Once', 2022, 139, 'US', ['Sci-Fi', 'Action', 'Comedy'], 7.8, '2025-11-09', 'Daniel Kwan', 'Michelle Yeoh'],
  ['Portrait of a Lady on Fire', 2019, 122, 'FR', ['Romance', 'Drama'], 8.1, '2025-11-16', 'Céline Sciamma', 'Noémie Merlant'],
  ['Possession', 1981, 124, 'DE', ['Horror', 'Drama'], 7.3, '2026-01-04', 'Andrzej Żuławski', 'Isabelle Adjani'],
  ['Wings of Desire', 1987, 128, 'DE', ['Fantasy', 'Romance'], 7.9, '2026-01-11', 'Wim Wenders', 'Bruno Ganz'],
  ['Aguirre, the Wrath of God', 1972, 93, 'DE', ['Adventure', 'History'], 7.6, '2026-01-18', 'Werner Herzog', 'Klaus Kinski'],
  ['The Great Beauty', 2013, 141, 'IT', ['Drama'], 7.7, '2026-01-25', 'Paolo Sorrentino', 'Toni Servillo'],
  ['Cinema Paradiso', 1988, 155, 'IT', ['Drama', 'Romance'], 8.3, '2026-02-01', 'Giuseppe Tornatore', 'Philippe Noiret'],
  ['Perfect Days', 2023, 124, 'JP', ['Drama'], 7.8, '2026-02-08', 'Wim Wenders', 'Kōji Yakusho'],
  ['The Zone of Interest', 2023, 105, 'GB', ['War', 'History'], 7.4, '2026-02-14', 'Jonathan Glazer', 'Sandra Hüller'],
  ['Anatomy of a Fall', 2023, 151, 'FR', ['Thriller', 'Mystery'], 7.7, '2026-02-15', 'Justine Triet', 'Sandra Hüller'],
  ['Nobody Knows', 2004, 141, 'JP', ['Drama'], 7.9, '2026-02-15', 'Hirokazu Kore-eda', 'Yūya Yagira'],
  ['Bicycle Thieves', 1948, 89, 'IT', ['Drama', 'History'], 8.2, '2026-02-20', 'Vittorio De Sica', 'Lamberto Maggiorani'],
  ['The Cremator', 1969, 95, 'CZ', ['Horror', 'Thriller'], 7.8, '2026-02-21', 'Juraj Herz', 'Rudolf Hrušínský'],
  ['Daisies', 1966, 76, 'CZ', ['Comedy'], 7.3, '2026-02-22', 'Věra Chytilová', 'Ivana Karbanová'],
];

const NOW = new Date('2026-02-22T00:00:00Z');
const COUNTRY = { KR: 'Corea del Sur', JP: 'Japón', HK: 'Hong Kong', FR: 'Francia', US: 'Estados Unidos', GB: 'Reino Unido', SU: 'Unión Soviética', BR: 'Brasil', MX: 'México', AR: 'Argentina', ES: 'España', AU: 'Australia', DE: 'Alemania', IT: 'Italia', CZ: 'Chequia' };
const MONTHS = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];

const films = RAW.map(([title, year, runtime, country, genres, rating, markedAt, director, actor], i) => ({
  id: i, title, year, runtime, country, genres, rating, markedAt, director, actor,
}));

const count = (arr) => arr.reduce((m, k) => ((m[k] = (m[k] ?? 0) + 1), m), {});
const sorted = (obj) => Object.entries(obj).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const hueOf = (title) => [...title].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);
const fmtDate = (iso) => { const [y, m, d] = iso.split('-').map(Number); return `${d} ${MONTHS[m - 1].slice(0, 3)} ${y}`; };
const fmtDateLong = (iso) => { const [y, m, d] = iso.split('-').map(Number); return `${d} de ${MONTHS[m - 1]} de ${y}`; };
const fmtMonthShort = (iso) => `${MONTHS[Number(iso.slice(5, 7)) - 1].slice(0, 3)} ${iso.slice(2, 4)}`;

const total = films.length;
const minutes = films.reduce((s, f) => s + f.runtime, 0);
const hours = Math.round(minutes / 60);
const genreCounts = sorted(count(films.flatMap((f) => f.genres)));
const countryCounts = sorted(count(films.map((f) => f.country)));
const directorCounts = sorted(count(films.map((f) => f.director)));
const actorCounts = sorted(count(films.map((f) => f.actor)));
const topDirector = directorCounts[0];
const topActor = actorCounts[0];
const directorRivals = directorCounts.slice(1).filter(([, n]) => n === topDirector[1]).map(([k]) => k);
const actorRivals = actorCounts.slice(1).filter(([, n]) => n === topActor[1]).map(([k]) => k);
const filmData = Object.fromEntries(films.map((f) => [f.id, {
  title: f.title, year: f.year, runtime: f.runtime, genres: f.genres, director: f.director,
  actor: f.actor, rating: f.rating, country: COUNTRY[f.country] ?? f.country,
  hue: hueOf(f.title),
}]));
const decadeCounts = sorted(count(films.map((f) => `${Math.floor(f.year / 10) * 10}s`))).sort((a, b) => a[0].localeCompare(b[0]));
const minYear = Math.min(...films.map((f) => f.year));
const maxYear = Math.max(...films.map((f) => f.year));
const favoriteDecade = [...decadeCounts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
const avgRating = (films.reduce((s, f) => s + f.rating, 0) / total).toFixed(1);

const monthCounts = count(films.map((f) => f.markedAt.slice(0, 7)));
const busiestMonthKey = sorted(monthCounts)[0][0];
const [bmY, bmM] = busiestMonthKey.split('-').map(Number);
const busiestMonth = `${MONTHS[bmM - 1]} ${bmY}`;
const busiestMonthCount = monthCounts[busiestMonthKey];

// consecutive months (ending at the newest marked month) with at least one mark
const allMonths = Object.keys(monthCounts).sort();
const streakMonths = (() => {
  const keys = [];
  const end = new Date(Date.UTC(NOW.getUTCFullYear(), NOW.getUTCMonth(), 1));
  for (let d = new Date(end); d >= new Date(Date.UTC(2025, 2, 1)); d.setUTCMonth(d.getUTCMonth() - 1)) {
    keys.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
  }
  let run = 0;
  for (const k of keys) { if (monthCounts[k]) run++; else break; }
  return run;
})();

// heatmap: 53 weeks ending at NOW, Sunday-first columns
const dayCounts = count(films.map((f) => f.markedAt));
const heat = (() => {
  const end = new Date(NOW);
  const endOfWeek = new Date(end);
  endOfWeek.setUTCDate(endOfWeek.getUTCDate() + (6 - endOfWeek.getUTCDay()));
  const start = new Date(endOfWeek);
  start.setUTCDate(start.getUTCDate() - 7 * 53 + 1);
  const weeks = [];
  for (let w = 0; w < 53; w++) {
    const col = [];
    for (let d = 0; d < 7; d++) {
      const day = new Date(start);
      day.setUTCDate(day.getUTCDate() + w * 7 + d);
      const iso = day.toISOString().slice(0, 10);
      const future = day > end;
      col.push({ iso, n: future ? 0 : (dayCounts[iso] ?? 0), future });
    }
    weeks.push(col);
  }
  return weeks;
})();
const maxDay = Math.max(...Object.values(dayCounts));
const markedDays = Object.keys(dayCounts).length;

const yearOptions = [...new Set(films.map((f) => f.markedAt.slice(0, 4)))].sort();
const yearCounts = count(films.map((f) => f.markedAt.slice(0, 4)));

const recent = [...films].sort((a, b) => b.markedAt.localeCompare(a.markedAt)).slice(0, 8);

/* --------------------------------------------------------------- helpers */
function poster(f, cls = 'poster') {
  const h = hueOf(f.title);
  const initials = f.title.replace(/[^\p{L}\s]/gu, '').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]).join('').toUpperCase();
  return `<span class="poster ${cls === 'poster' ? '' : cls}" style="--h:${h}" aria-hidden="true"><span class="poster__ini">${esc(initials)}</span><span class="poster__t">${esc(f.title)}</span></span>`;
}

/* ------------------------------------------------------------------ css */
const BASE = `
*{box-sizing:border-box}
html{font-size:16px}
body{margin:0;min-height:100vh;line-height:1.4;color:var(--text);background:var(--bg);font-family:var(--font-body);overflow-x:hidden}
body[data-theme=classic]{--bg:#070a17;--bg-soft:#0f1631;--bg-hover:#1b2649;--line:#2b3966;--text:#f2f5ff;--muted:#9fb0d8;--accent:#3b6fe0;--accent-hover:#5b8cff;--accent-cyan:#22d3ee;--accent-violet:#8b5cf6;--focus:#67e8f9;--radius:14px;--shadow:0 18px 40px rgba(0,0,0,.55);--font-body:'Segoe UI','Noto Sans',system-ui,-apple-system,sans-serif;--font-display:var(--font-body);--font-title:var(--font-body);--title-style:normal;--title-color:var(--text);--title-shadow:none;--panel:#0c1226;--panel-text:#f2f5ff;--panel-muted:#9fb0d8;--panel-line:#2b3966;--card-bg:#0f1631;--card-line:#2b3966;--glow:none;--brand-color:#3b6fe0;--brand-spacing:.28em}
body[data-theme=videoclub]{--bg:#130e22;--bg-soft:#211a38;--bg-hover:#2e2550;--line:#4a3d72;--text:#fbf3e4;--muted:#cfc3e6;--accent:#c8102e;--accent-hover:#e5203f;--focus:#ffd23f;--radius:6px;--shadow:0 14px 30px rgba(0,0,0,.6);--font-body:'Segoe UI','Noto Sans',system-ui,sans-serif;--font-display:Impact,Haettenschweiler,'Arial Narrow Bold','Segoe UI',sans-serif;--font-title:'Brush Script MT','Segoe Script',cursive;--title-style:italic;--title-color:#ff4f6d;--title-shadow:0 0 6px rgba(255,60,100,.9),0 0 22px rgba(255,40,90,.6);--panel:#efe3c8;--panel-text:#2a2018;--panel-muted:#5b4a36;--panel-line:#b9a682;--card-bg:#231b3b;--card-line:#5c4c8a;--glow:0 0 14px rgba(255,60,120,.6);--brand-color:#fff;--brand-spacing:.06em}
.backdrop{position:fixed;inset:0;z-index:0;pointer-events:none;overflow:hidden}
body[data-theme=classic] .backdrop{background:radial-gradient(1200px 600px at 15% -10%,rgba(59,111,224,.34),transparent 70%),radial-gradient(900px 500px at 100% 0%,rgba(34,211,238,.2),transparent 65%),radial-gradient(950px 520px at 70% 110%,rgba(139,92,246,.2),transparent 70%),#070a17}
.vc-shelf{display:none}
body[data-theme=videoclub] .backdrop{background:radial-gradient(600px 300px at 60% 0%,rgba(255,200,120,.16),transparent 70%),linear-gradient(180deg,#1a1230,#130e22 60%)}
body[data-theme=videoclub] .vc-shelf{display:block;top:0;bottom:0;width:140px;opacity:.75;background:
 repeating-linear-gradient(180deg,transparent 0 118px,#3a2314 118px 132px),
 repeating-linear-gradient(90deg,#b01c2e 0 16px,#1d3f8a 16px 30px,#e8a92e 30px 42px,#1b1b1b 42px 46px,#5e2a86 46px 62px,#2c7a5a 62px 74px,#d9d2bd 74px 86px,#18295c 86px 100px);
 -webkit-mask-image:linear-gradient(90deg,#000,rgba(0,0,0,.25));mask-image:linear-gradient(90deg,#000,rgba(0,0,0,.25))}
body[data-theme=videoclub] .vc-shelf.l{left:0}
body[data-theme=videoclub] .vc-shelf.r{right:0;transform:scaleX(-1)}
.page{position:relative;z-index:1;padding:0 64px 56px;max-width:1440px;margin:0 auto}
body[data-theme=videoclub] .page{padding:0 160px 56px}
.topbar{position:relative;z-index:2;display:flex;align-items:center;gap:36px;padding:16px 64px;border-bottom:1px solid var(--line);background:linear-gradient(180deg,rgba(0,0,0,.7),rgba(0,0,0,.25))}
body[data-theme=videoclub] .topbar{background:#0d0919;border-bottom:3px solid #c8102e;padding:16px 160px}
.brand{font:800 26px/1 var(--font-display);color:var(--brand-color);letter-spacing:var(--brand-spacing);text-decoration:none;text-shadow:var(--glow)}
body[data-theme=videoclub] .brand{font-size:32px;display:flex;align-items:center;gap:12px}
body[data-theme=videoclub] .brand::before{content:"";width:44px;height:22px;background:repeating-linear-gradient(180deg,#ff3b3b 0 4px,transparent 4px 6px,#ff9a1f 6px 10px,transparent 10px 12px,#ffd23f 12px 16px,transparent 16px 22px)}
.nav{display:flex;gap:8px}
.nav a{color:var(--muted);text-decoration:none;padding:8px 18px;border-radius:999px;font:600 16px/1.2 var(--font-display);border:1px solid transparent}
body[data-theme=videoclub] .nav a{border-radius:6px;text-transform:uppercase;font-size:20px;letter-spacing:.03em}
.nav a[aria-current=page]{color:var(--text);border-color:var(--accent);background:color-mix(in srgb,var(--accent) 22%,transparent);box-shadow:var(--glow)}
.nav a:hover{color:var(--text);background:var(--bg-hover)}
.user{margin-left:auto;color:var(--muted);font-size:14px}
a:focus-visible,button:focus-visible,[tabindex]:focus-visible{outline:3px solid var(--focus);outline-offset:3px}
.head{display:flex;align-items:flex-end;justify-content:space-between;gap:24px;margin:30px 0 20px}
.title{margin:0;font:700 42px/1.05 var(--font-title);font-style:var(--title-style);color:var(--title-color);text-shadow:var(--title-shadow)}
body[data-theme=videoclub] .title{font-size:62px;font-weight:400}
.sub{margin:8px 0 0;color:var(--muted);font-size:15px;max-width:64ch}
body[data-theme=videoclub] .sub{font-style:italic;color:#f1e6cf}
.note{font:13px/1.5 var(--font-body);color:var(--muted)}
.kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:14px;margin:0 0 18px}
.kpi{padding:14px 18px;border-radius:var(--radius);border:1px solid var(--line);background:var(--bg-soft);box-shadow:inset 0 0 22px color-mix(in srgb,var(--tone,var(--accent)) 18%,transparent)}
.kpi b{display:block;font:700 30px/1.05 var(--font-display);color:var(--text)}
.kpi span{display:block;margin-top:4px;font-size:13px;letter-spacing:.04em;text-transform:uppercase;color:var(--muted);font-weight:700}
.kpi small{display:block;margin-top:2px;font-size:13px;color:var(--tone,var(--accent))}
.poster{position:relative;display:flex;flex-direction:column;justify-content:space-between;padding:8px;border-radius:8px;overflow:hidden;background:linear-gradient(160deg,hsl(var(--h) 55% 32%),hsl(calc(var(--h) + 40) 60% 12%))}
.poster__ini{font:800 26px/1 var(--font-display);color:rgba(255,255,255,.9);letter-spacing:.02em}
.poster__t{font:700 10px/1.15 var(--font-body);color:rgba(255,255,255,.86);text-transform:uppercase;letter-spacing:.04em}
.badge{display:inline-flex;align-items:center;gap:6px;padding:3px 10px;border-radius:999px;font:700 11px/1.4 var(--font-body);text-transform:uppercase;letter-spacing:.04em;color:var(--text);border:1px solid color-mix(in srgb,var(--tone,var(--muted)) 62%,transparent);background:color-mix(in srgb,var(--tone,var(--muted)) 16%,transparent)}
.b-watch{--tone:#c08bff}
.btn{display:inline-flex;align-items:center;gap:8px;padding:8px 16px;border-radius:999px;border:1px solid var(--line);background:var(--bg-soft);color:var(--text);font:600 14px/1.2 var(--font-body);cursor:pointer}
.btn:hover{background:var(--bg-hover)}
@media (prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important}}
`;

/* ============================================== 01/04 — estantería (casete + film) */
const LIGHTBOX_CSS = `
dialog.lightbox{width:min(940px,92vw);max-width:none;padding:0;border:1px solid var(--line);border-radius:var(--radius);background:var(--bg-soft);color:var(--text);box-shadow:var(--shadow)}
dialog.lightbox::backdrop{background:rgba(4,6,14,.74);backdrop-filter:blur(3px)}
.lb__grid{display:grid;grid-template-columns:300px 1fr;gap:28px;padding:28px}
.lb__poster{width:300px;aspect-ratio:2/3;border-radius:10px;border:1px solid rgba(255,255,255,.14);box-shadow:0 18px 40px rgba(0,0,0,.55);padding:14px}
.lb__poster .poster__ini{font-size:56px}
.lb__poster .poster__t{font-size:16px;letter-spacing:.06em}
.lb__info{min-width:0;display:flex;flex-direction:column;justify-content:center}
.lb__kicker{margin:0 0 6px;font:700 12px/1 var(--font-body);letter-spacing:.1em;text-transform:uppercase;color:var(--muted)}
.lb__title{margin:0 0 6px;font:700 34px/1.08 var(--font-display);color:var(--text)}
.lb__sub{margin:0 0 16px;color:var(--muted);font-size:14px}
.lb__facts{display:grid;grid-template-columns:1fr 1fr;gap:12px 18px;margin:0 0 16px;padding:14px 0;border-top:1px solid var(--line);border-bottom:1px solid var(--line)}
.lb__facts div{min-width:0}
.lb__facts dt{font:700 11px/1 var(--font-body);letter-spacing:.09em;text-transform:uppercase;color:var(--muted);margin-bottom:4px}
.lb__facts dd{margin:0;font:600 15px/1.3 var(--font-body);color:var(--text);overflow-wrap:anywhere}
.lb__genres{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 18px}
.lb__note{margin:0 0 18px;font-size:13px;line-height:1.5;color:var(--muted)}
.lb__actions{display:flex;gap:10px;flex-wrap:wrap}
.lb__close{position:absolute;top:14px;right:14px;width:40px;height:40px;border-radius:999px;border:1px solid var(--line);background:var(--bg);color:var(--text);font-size:18px;cursor:pointer;line-height:1}
.lb__close:hover{background:var(--bg-hover)}
.lb__close:focus-visible{outline:3px solid var(--focus);outline-offset:2px}
body[data-theme=videoclub] dialog.lightbox{background:#efe3c8;color:#2a2018;border:3px solid #c8102e;border-radius:8px}
body[data-theme=videoclub] .lb__title{font:400 44px/1 var(--font-title);font-style:italic;color:#b01c2e}
body[data-theme=videoclub] .lb__kicker,body[data-theme=videoclub] .lb__sub,body[data-theme=videoclub] .lb__note,body[data-theme=videoclub] .lb__facts dt{color:#5b4a36}
body[data-theme=videoclub] .lb__facts{border-color:#b9a682}
body[data-theme=videoclub] .lb__facts dd{color:#2a2018}
body[data-theme=videoclub] .lb__close{background:#fbf3e4;color:#2a2018;border-color:#b9a682}
body[data-theme=videoclub] .btn{background:#fbf3e4;color:#2a2018;border-color:#b9a682}
body[data-theme=videoclub] .genrechip{border-color:#b9a682;color:#5b4a36;background:#fbf3e4}
body[data-theme=videoclub] .btn:hover{background:#efe0bf}
@media (max-width:820px){.lb__grid{grid-template-columns:1fr}.lb__poster{width:min(260px,60vw)}}
`;

function filmJson() {
  return `<script type="application/json" id="film-data">${JSON.stringify(filmData).replace(/</g, '\\u003c')}</script>`;
}

const LIGHTBOX_JS = `
(function(){
  var DATA = JSON.parse(document.getElementById('film-data').textContent);
  var lb = document.getElementById('lightbox');
  var poster = document.getElementById('lb-poster');
  function fill(f){
    poster.style.setProperty('--h', f.hue);
    poster.innerHTML = '<span class="poster__ini"></span><span class="poster__t"></span>';
    poster.querySelector('.poster__ini').textContent = f.title.replace(/[^\\p{L}\\s]/gu, '').split(/\\s+/).filter(Boolean).slice(0,2).map(function(w){return w[0];}).join('').toUpperCase();
    poster.querySelector('.poster__t').textContent = f.title;
    document.getElementById('lb-title').textContent = f.title;
    document.getElementById('lb-sub').textContent = f.year + ' · ' + Math.floor(f.runtime/60) + ' h ' + String(f.runtime%60).padStart(2,'0') + ' min · ' + f.country + ' · TMDB ' + f.rating.toFixed(1);
    document.getElementById('lb-genres').innerHTML = '';
    f.genres.forEach(function(g){
      var el = document.createElement('span'); el.className = 'genrechip'; el.textContent = g;
      document.getElementById('lb-genres').appendChild(el);
    });
    document.getElementById('lb-director').textContent = f.director;
    document.getElementById('lb-actor').textContent = f.actor;
  }
  document.addEventListener('click', function(e){
    var card = e.target.closest('[data-film-id]');
    if (card) { fill(DATA[card.getAttribute('data-film-id')]); if (!lb.open) lb.showModal(); return; }
    if (e.target.closest('[data-lb-close]')) lb.close();
  });
  lb.addEventListener('click', function(e){ if (e.target === lb) lb.close(); });
})();
`;

const LIGHTBOX_HTML = `<dialog class="lightbox" id="lightbox" aria-labelledby="lb-title">
  <button type="button" class="lb__close" data-lb-close aria-label="Cerrar carátula">✕</button>
  <div class="lb__grid">
    <div class="poster lb__poster" id="lb-poster" aria-hidden="true"></div>
    <div class="lb__info">
      <p class="lb__kicker">Película vista</p>
      <h2 class="lb__title" id="lb-title">—</h2>
      <p class="lb__sub" id="lb-sub"></p>
      <div class="lb__genres" id="lb-genres"></div>
      <dl class="lb__facts">
        <div><dt>Director</dt><dd id="lb-director"></dd></div>
        <div><dt>Reparto principal</dt><dd id="lb-actor"></dd></div>
      </dl>
      <div class="lb__actions">
        <button type="button" class="btn btn--primary">Ir a la ficha</button>
        <button type="button" class="btn">Quitar de vistas</button>
        <button type="button" class="btn btn--ghost" data-lb-close>Cerrar</button>
      </div>
    </div>
  </div>
</dialog>
${filmJson()}
<script>${LIGHTBOX_JS}</script>`;

function natLabel(count, one, many) { return `${count} ${count === 1 ? one : many}`; }
function decadeGroups(per) {
  const byDecade = new Map();
  for (const f of [...films].sort((a, b) => b.year - a.year || a.title.localeCompare(b.title))) {
    const k = Math.floor(f.year / 10) * 10;
    if (!byDecade.has(k)) byDecade.set(k, []);
    byDecade.get(k).push(f);
  }
  return [...byDecade].sort((a, b) => b[0] - a[0]).map(([k, list]) => ({
    label: `Los ${k}`, decade: k, total: list.length, list: list.slice(0, per), extra: Math.max(0, list.length - per),
  }));
}

/* ------------------------------------------------ videoclub: cassette */
function artboardShelfCassette() {
  const groups = decadeGroups(5);
  const rows = groups.map((g, i) => `
    <section class="shelfrow" aria-labelledby="shelf-${i}">
      <div class="shelfhead"><h2 id="shelf-${i}">${esc(g.label)}</h2><span class="shelfcount">${natLabel(g.total, 'cinta', 'cintas')}</span></div>
      <ul class="shelf">
        ${g.list.map((f) => `
          <li>
            <button class="tape" data-film-id="${f.id}" aria-label="Ver la carátula de ${esc(f.title)} (${f.year})">
              ${poster(f, 'tape__cover')}
              <span class="tape__label"><span class="tape__name">${esc(f.title)}</span><span class="tape__year">${f.year}</span></span>
              <span class="tape__eye badge b-watch">👁 Vista</span>
            </button>
          </li>`).join('')}
        ${g.extra ? `<li><div class="tape tape--more" aria-hidden="true"><span class="tape__more">+${g.extra}</span><span class="tape__moretxt">cintas más<br>en esta década</span></div></li>` : ''}
      </ul>
      <div class="plank" aria-hidden="true"></div>
    </section>`).join('');

  return `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Estantería VHS — Pelis que viste</title><style>${BASE}${LIGHTBOX_CSS}
.page{padding:0 160px 56px}
.topbar{padding:16px 160px}
.head{margin-top:26px}
.award{display:inline-flex;align-items:center;gap:10px;margin:12px 0 0;padding:8px 16px;border-radius:999px;border:2px dashed #ffd23f;background:rgba(255,210,63,.12);color:#fff3cf;font:700 14px/1 var(--font-display);text-transform:uppercase;letter-spacing:.05em}
.kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:14px;margin:20px 0 22px}
.kpi{position:relative;display:block;padding:12px 18px 12px 22px;border-radius:6px;border:2px solid #4a3d72;background:rgba(13,9,25,.72);color:#fbf3e4;box-shadow:inset 0 0 22px rgba(0,0,0,.45)}
.kpi::before{content:"";position:absolute;left:9px;top:50%;transform:translateY(-50%);width:4px;height:calc(100% - 22px);border-radius:2px;background:var(--tone,#ffd23f)}
.kpi b{display:block;font:400 30px/1.05 var(--font-display);color:var(--tone,#ffd23f);letter-spacing:.01em;overflow-wrap:anywhere}
.kpi span{display:block;margin-top:4px;font:700 12px/1 var(--font-display);letter-spacing:.1em;text-transform:uppercase;color:#cfc3e6}
.kpi small{display:block;margin-top:3px;font:italic 13px/1.2 var(--font-body);color:#f1e6cf;opacity:.85}
.shelfrow{margin:0 0 22px}
.shelfhead{display:flex;align-items:baseline;gap:14px;margin:0 0 10px}
.shelfhead h2{margin:0;font:400 40px/1 var(--font-title);font-style:italic;color:#ff8fa6;text-shadow:0 0 6px rgba(255,60,100,.55)}
.shelfcount{font:700 15px/1 var(--font-display);letter-spacing:.08em;text-transform:uppercase;color:#cfc3e6}
.shelf{list-style:none;display:flex;flex-wrap:wrap;gap:14px;margin:0;padding:0 0 0 4px;align-items:flex-end;min-height:214px}
.shelf li{flex:0 0 auto}
.tape{position:relative;display:flex;flex-direction:column;gap:8px;width:142px;padding:10px 10px 12px;border-radius:4px;border:2px solid #0a0714;background:linear-gradient(180deg,#2a2144,#1b1530);box-shadow:0 10px 18px rgba(0,0,0,.55);cursor:pointer;text-align:left;font:inherit;color:inherit;transition:transform .16s ease,box-shadow .16s ease}
.shelf li:nth-child(3n) .tape{transform:rotate(-.7deg)}
.shelf li:nth-child(4n) .tape{transform:rotate(.6deg)}
.tape:hover,.tape:focus-visible{transform:translateY(-10px) rotate(0deg);box-shadow:0 18px 26px rgba(0,0,0,.65),0 0 16px rgba(255,90,140,.45);z-index:2}
.tape__cover{height:142px;border:1px solid #0a0714}
.tape__label{display:flex;flex-direction:column;gap:2px;padding:6px 8px;border-radius:2px;background:#efe3c8;color:#2a2018;border:1px solid #b9a682;box-shadow:inset 0 -6px 10px rgba(0,0,0,.08)}
.tape__name{font:400 17px/1.15 'Brush Script MT','Segoe Script',cursive;font-style:italic;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.tape__year{font:700 11px/1 var(--font-body);letter-spacing:.06em;color:#8f0b14}
.tape__eye{position:absolute;top:6px;right:6px;font-size:10px;background:rgba(20,10,30,.82);border-color:#c08bff}
.tape--more{justify-content:center;align-items:center;gap:6px;height:214px;border-style:dashed;background:rgba(13,9,25,.6);color:#ffd23f}
.tape__more{font:800 44px/1 var(--font-display)}
.tape__moretxt{font:700 13px/1.3 var(--font-display);letter-spacing:.06em;text-transform:uppercase;color:#cfc3e6;text-align:center}
.plank{height:16px;margin:0 -8px;border-radius:3px;background:linear-gradient(180deg,#6b4423,#3a2314);box-shadow:0 8px 14px rgba(0,0,0,.5)}
.shelftail{display:flex;justify-content:space-between;align-items:center;gap:20px;margin-top:26px;padding:14px 20px;border-radius:6px;border:2px solid #4a3d72;background:rgba(13,9,25,.72);color:#cfc3e6;font-size:14px}
.genrechip{padding:3px 12px;border-radius:999px;border:1px solid var(--line);font:600 12px/1.5 var(--font-body);letter-spacing:.03em;text-transform:uppercase;color:var(--muted)}
@media (max-width:1400px){.page,.topbar{padding-left:100px;padding-right:100px}}
@media (max-width:1100px){.page,.topbar{padding-left:32px;padding-right:32px}.kpis{grid-template-columns:repeat(2,1fr)}}
</style></head>
<body data-theme="videoclub">
<div class="backdrop"><div class="vc-shelf l"></div><div class="vc-shelf r"></div></div>
<header class="topbar">
  <a class="brand" href="#">CINEMA</a>
  <nav class="nav" aria-label="Principal">
    <a href="#">Dashboard</a><a href="#">Browse</a><a href="#">Library</a><a href="#" aria-current="page">Watched</a><a href="#">Settings</a>
  </nav>
  <span class="user">Rodrigo</span>
</header>
<main class="page">
  <div class="head">
    <div>
      <h1 class="title">Lo que ya viste</h1>
      <p class="sub">${total} cintas en tu estantería · ${hours} h de cine · agrupadas por década de estreno.</p>
    </div>
    <span class="badge b-watch">${total} vistas</span>
  </div>
  <div class="kpis">
    <div class="kpi" style="--tone:#ffd23f"><b>${total} · ${hours} h</b><span>Cintas en la estantería</span><small>de ${minYear} a ${maxYear}</small></div>
    <div class="kpi" style="--tone:#ff4f6d"><b>${esc(genreCounts[0][0])}</b><span>Género más visto</span><small>${genreCounts[0][1]} de ${total} cintas · luego ${esc(genreCounts[1][0])} (${genreCounts[1][1]})</small></div>
    <div class="kpi" style="--tone:#c08bff"><b>${esc(topDirector[0])}</b><span>Director más visto</span><small>${natLabel(topDirector[1], 'peli', 'pelis')}${directorRivals.length ? ` · empata con ${esc(directorRivals.join(', '))}` : ''}</small></div>
    <div class="kpi" style="--tone:#22d3ee"><b>${esc(topActor[0])}</b><span>Actor más visto</span><small>${natLabel(topActor[1], 'peli', 'pelis')}${actorRivals.length ? ` · empatan ${actorRivals.length + 1} con ${topActor[1]}` : ''}</small></div>
  </div>
  ${rows}
  <div class="shelftail">
    <span>Tocá una cinta para ver la carátula en grande. Marcá una peli como vista desde su ficha aunque no la tengas descargada: la cinta entra igual.</span>
    <button class="btn">Ver por género</button>
  </div>
</main>
${LIGHTBOX_HTML}
</body></html>`;
}

/* ------------------------------------------------- classic: film strip */
function artboardShelfFilm() {
  const groups = decadeGroups(6);
  const rows = groups.map((g, i) => `
    <section class="striprow" aria-labelledby="strip-${i}">
      <div class="striphead">
        <h2 id="strip-${i}">${esc(g.label)}</h2>
        <span class="striprule" aria-hidden="true"></span>
        <span class="stripcount">${natLabel(g.total, 'fotograma', 'fotogramas')}</span>
      </div>
      <div class="strip">
        ${g.list.map((f) => `
          <button class="frame" data-film-id="${f.id}" aria-label="Ver la carátula de ${esc(f.title)} (${f.year})">
            <span class="frame__img">${poster(f, 'frame__cover')}</span>
            <span class="frame__cap"><b>${esc(f.title)}</b><em>${f.year}</em></span>
          </button>`).join('')}
        ${g.extra ? `<div class="frame frame--more" aria-hidden="true"><span class="frame__img frame__img--more">+${g.extra}</span><span class="frame__cap"><b>fotogramas más</b><em>esta década</em></span></div>` : ''}
      </div>
    </section>`).join('');

  return `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Estantería de film — Pelis que viste</title><style>${BASE}${LIGHTBOX_CSS}
.head{margin-top:32px}
.kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:14px;margin:22px 0 24px}
.kpi{padding:14px 18px;border-radius:var(--radius);border:1px solid var(--line);background:var(--bg-soft);box-shadow:inset 0 0 22px color-mix(in srgb,var(--tone,var(--accent)) 18%,transparent)}
.kpi b{display:block;font:700 28px/1.05 var(--font-display);color:var(--text);overflow-wrap:anywhere}
.kpi span{display:block;margin-top:5px;font:700 12px/1 var(--font-body);letter-spacing:.09em;text-transform:uppercase;color:var(--muted)}
.kpi small{display:block;margin-top:3px;font-size:13px;line-height:1.35;color:var(--tone,var(--accent))}
.striprow{margin:0 0 22px}
.striphead{display:flex;align-items:center;gap:14px;margin:0 0 10px}
.striphead h2{margin:0;font:700 17px/1 var(--font-display);letter-spacing:.14em;text-transform:uppercase;color:var(--text)}
.striprule{flex:1;height:1px;background:linear-gradient(90deg,var(--line),transparent)}
.stripcount{font:600 12px/1 var(--font-body);letter-spacing:.08em;text-transform:uppercase;color:var(--muted)}
.strip{position:relative;display:flex;flex-wrap:wrap;gap:14px;padding:26px 20px;border-radius:6px;background:linear-gradient(180deg,#0b1022,#05070f);border:1px solid #1b2444;box-shadow:var(--shadow)}
.strip::before,.strip::after{content:"";position:absolute;left:0;right:0;height:9px;background-image:radial-gradient(3px 4px at 6px 50%,rgba(226,236,255,.72) 98%,transparent 100%);background-size:22px 9px;background-repeat:repeat-x}
.strip::before{top:8px}
.strip::after{bottom:8px}
.frame{position:relative;display:flex;flex-direction:column;gap:8px;width:132px;padding:0;border:0;background:transparent;cursor:pointer;text-align:left;font:inherit;color:inherit;transition:transform .16s ease}
.frame__img{display:block;padding:5px;border-radius:3px;background:#05070f;border:1px solid #2b3966;box-shadow:0 8px 16px rgba(0,0,0,.5);transition:border-color .16s ease,box-shadow .16s ease}
.frame__cover{height:176px;border-radius:2px}
.frame:hover,.frame:focus-visible{transform:translateY(-6px)}
.frame:hover .frame__img,.frame:focus-visible .frame__img{border-color:var(--accent-cyan);box-shadow:0 12px 22px rgba(0,0,0,.6),0 0 16px color-mix(in srgb,var(--accent-cyan) 45%,transparent)}
.frame__cap b{display:block;font:600 13px/1.25 var(--font-body);color:var(--text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.frame__cap em{display:block;margin-top:2px;font:600 11px/1 var(--font-body);font-style:normal;letter-spacing:.06em;text-transform:uppercase;color:var(--muted)}
.frame--more .frame__img{display:flex;align-items:center;justify-content:center;height:186px;border-style:dashed;border-color:var(--line);font:700 34px/1 var(--font-display);color:var(--muted)}
.frame--more .frame__cap b{color:var(--muted)}
.trailer{display:flex;justify-content:space-between;align-items:center;gap:18px;margin-top:26px;padding:14px 20px;border-radius:var(--radius);border:1px solid var(--line);background:var(--bg-soft);color:var(--muted);font-size:14px}
.genrechip{padding:3px 12px;border-radius:999px;border:1px solid var(--line);font:600 12px/1.5 var(--font-body);letter-spacing:.03em;text-transform:uppercase;color:var(--muted)}
@media (max-width:1100px){.page,.topbar{padding-left:32px;padding-right:32px}.kpis{grid-template-columns:repeat(2,1fr)}}
</style></head>
<body data-theme="classic">
<div class="backdrop"></div>
<header class="topbar">
  <a class="brand" href="#">CINEMA</a>
  <nav class="nav" aria-label="Principal">
    <a href="#">Dashboard</a><a href="#">Browse</a><a href="#">Library</a><a href="#" aria-current="page">Watched</a><a href="#">Settings</a>
  </nav>
  <span class="user">Rodrigo</span>
</header>
<main class="page">
  <div class="head">
    <div>
      <h1 class="title">Lo que ya viste</h1>
      <p class="sub">${total} fotogramas en tu estantería · ${hours} h de cine · agrupados por década de estreno.</p>
    </div>
    <span class="badge b-watch">${total} vistas</span>
  </div>
  <div class="kpis">
    <div class="kpi" style="--tone:var(--accent)"><b>${total} · ${hours} h</b><span>Pelis vistas</span><small>de ${minYear} a ${maxYear}</small></div>
    <div class="kpi" style="--tone:var(--accent-cyan)"><b>${esc(genreCounts[0][0])}</b><span>Género más visto</span><small>${genreCounts[0][1]} de ${total} pelis · luego ${esc(genreCounts[1][0])} (${genreCounts[1][1]})</small></div>
    <div class="kpi" style="--tone:var(--accent-violet)"><b>${esc(topDirector[0])}</b><span>Director más visto</span><small>${natLabel(topDirector[1], 'peli', 'pelis')}${directorRivals.length ? ` · empata con ${esc(directorRivals.join(', '))}` : ''}</small></div>
    <div class="kpi" style="--tone:#c08bff"><b>${esc(topActor[0])}</b><span>Actor más visto</span><small>${natLabel(topActor[1], 'peli', 'pelis')}${actorRivals.length ? ` · empatan ${actorRivals.length + 1} con ${topActor[1]}` : ''}</small></div>
  </div>
  ${rows}
  <div class="trailer">
    <span>Tocá un fotograma para ver la carátula en grande. Marcá una peli como vista desde su ficha aunque no la tengas descargada: el fotograma entra igual.</span>
    <button class="btn">Ver por género</button>
  </div>
</main>
${LIGHTBOX_HTML}
</body></html>`;
}

/* ============================================== 02 — heatmap */
function artboardHeatmap() {
  const level = (n) => (n === 0 ? 0 : n === 1 ? 1 : n === 2 ? 2 : 3);
  const cells = heat.map((week, w) => `<div class="col">` + week.map((d, di) => {
    const l = level(d.n);
    const label = d.future ? '' : `${fmtDate(d.iso)}${d.n ? ` — ${d.n} ${d.n === 1 ? 'peli marcada' : 'pelis marcadas'}` : ''}`;
    return `<div class="cell l${l}${d.future ? ' f' : ''}" title="${esc(label)}" aria-label="${esc(label || 'sin datos')}"${d.future ? ' aria-hidden="true"' : ''}></div>`;
  }).join('') + `</div>`).join('');

  // month labels under the columns
  const monthLabel = heat.map((week) => {
    const firstOfMonth = week.find((d) => d.iso.endsWith('-01'));
    if (!firstOfMonth) return '<span></span>';
    return `<span>${MONTHS[Number(firstOfMonth.iso.slice(5, 7)) - 1].slice(0, 3)}</span>`;
  }).join('');

  return `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Heatmap de marcadas — Pelis que viste</title><style>${BASE}
.head{margin-top:34px}
.hint{display:flex;gap:10px;align-items:flex-start;margin:0 0 18px;padding:12px 16px;border-radius:var(--radius);border:1px solid color-mix(in srgb,var(--accent-cyan) 45%,transparent);background:color-mix(in srgb,var(--accent-cyan) 12%,transparent);color:var(--text);font:14px/1.45 var(--font-body)}
.hint b{color:var(--accent-cyan)}
.kpis{grid-template-columns:repeat(4,1fr)}
.panel{padding:20px 22px;border-radius:var(--radius);border:1px solid var(--line);background:var(--bg-soft);box-shadow:var(--shadow)}
.panelhead{display:flex;align-items:center;justify-content:space-between;gap:16px;margin-bottom:16px}
.panelhead h2{margin:0;font:700 20px/1.2 var(--font-display);letter-spacing:.01em}
.years{display:flex;gap:8px}
.ychip{padding:5px 14px;border-radius:999px;border:1px solid var(--line);background:transparent;color:var(--muted);font:600 13px/1.2 var(--font-body);cursor:pointer}
.ychip[aria-pressed=true]{color:var(--text);border-color:var(--accent);background:color-mix(in srgb,var(--accent) 22%,transparent)}
.heatwrap{display:grid;grid-template-columns:26px 1fr;gap:8px;align-items:start}
.days{display:grid;grid-template-rows:repeat(7,1fr);gap:4px;font:11px/1 var(--font-body);color:var(--muted);height:100%}
.days span{display:flex;align-items:center;justify-content:flex-end}
.grid{display:grid;grid-auto-flow:column;grid-auto-columns:1fr;gap:4px}
.col{display:grid;grid-template-rows:repeat(7,1fr);gap:4px;min-width:0}
.cell{border-radius:4px;width:100%;aspect-ratio:1;border:1px solid rgba(43,57,102,.9);background:rgba(27,38,73,.55)}
.cell.l1{background:color-mix(in srgb,var(--accent) 40%,var(--bg-soft));border-color:color-mix(in srgb,var(--accent) 55%,transparent)}
.cell.l2{background:color-mix(in srgb,var(--accent) 72%,var(--bg-soft));border-color:var(--accent)}
.cell.l3{background:var(--accent-cyan);border-color:var(--accent-cyan);box-shadow:0 0 10px color-mix(in srgb,var(--accent-cyan) 55%,transparent)}
.cell.f{border-style:dashed;opacity:.35}
.months{display:grid;grid-auto-flow:column;grid-auto-columns:1fr;gap:4px;margin:8px 0 0 34px;font:11px/1 var(--font-body);color:var(--muted)}
.legend{display:flex;align-items:center;gap:8px;justify-content:flex-end;margin:14px 0 0;font-size:12px;color:var(--muted)}
.legend i{width:12px;height:12px;border-radius:3px;display:block;border:1px solid rgba(43,57,102,.9)}
.legend i.l1{background:color-mix(in srgb,var(--accent) 40%,var(--bg-soft))}
.legend i.l2{background:color-mix(in srgb,var(--accent) 72%,var(--bg-soft))}
.legend i.l3{background:var(--accent-cyan)}
.twocol{display:grid;grid-template-columns:1.1fr 1fr;gap:16px;margin-top:16px}
.callout{margin:0;padding:18px 20px;border-radius:var(--radius);border:1px solid color-mix(in srgb,var(--accent-violet) 45%,transparent);background:color-mix(in srgb,var(--accent-violet) 14%,transparent)}
.callout b{display:block;font:700 24px/1.15 var(--font-display);margin-bottom:6px}
.callout p{margin:0;font-size:14px;color:var(--muted);line-height:1.5}
.recent{display:grid;grid-template-columns:repeat(4,1fr);gap:12px}
.recent figure{margin:0}
.recent .poster{aspect-ratio:2/3}
.recent figcaption{margin-top:6px;font-size:12px;color:var(--muted);line-height:1.3}
.recent figcaption b{display:block;color:var(--text);font-size:13px;font-weight:600}
@media (max-width:1100px){.page{padding:0 32px 48px}.topbar{padding:16px 32px}.kpis{grid-template-columns:repeat(2,1fr)}.twocol{grid-template-columns:1fr}}
</style></head>
<body data-theme="classic">
<div class="backdrop"></div>
<header class="topbar">
  <a class="brand" href="#">CINEMA</a>
  <nav class="nav" aria-label="Principal">
    <a href="#">Dashboard</a><a href="#">Browse</a><a href="#">Library</a><a href="#" aria-current="page">Watched</a><a href="#">Settings</a>
  </nav>
  <span class="user">Rodrigo</span>
</header>
<main class="page">
  <div class="head">
    <div>
      <h1 class="title">Marcadas</h1>
      <p class="sub">Cada cuadradito es un día en que marcaste algo como visto.</p>
    </div>
  </div>
  <p class="hint"><span aria-hidden="true">👁</span><span><b>Ojo con la fecha:</b> el dato guardado es el día en que marcaste la peli, no el día en que la viste. Como acá también se marcan pelis viejas que ya habías visto, este mapa mide tu memoria cinéfila, no tu agenda.</span></p>
  <div class="kpis">
    <div class="kpi" style="--tone:var(--accent)"><b>${total}</b><span>Pelis marcadas</span><small>${markedDays} días distintos</small></div>
    <div class="kpi" style="--tone:var(--accent-cyan)"><b>${hours} h</b><span>De cine acumulado</span><small>${minutes} minutos</small></div>
    <div class="kpi" style="--tone:var(--accent-violet)"><b>${esc(genreCounts[0][0])}</b><span>Género más visto</span><small>${genreCounts[0][1]} de ${total} pelis</small></div>
    <div class="kpi" style="--tone:#ffb454"><b>${streakMonths} meses</b><span>Racha activa</span><small>al menos una marca por mes</small></div>
  </div>
  <section class="panel">
    <div class="panelhead">
      <h2>Actividad de marcado — últimas 53 semanas</h2>
      <div class="years" role="group" aria-label="Elegir año">
        ${yearOptions.map((y) => `<button class="ychip" aria-pressed="${y === yearOptions[yearOptions.length - 1] ? 'true' : 'false'}">${y} · ${yearCounts[y]}</button>`).join('')}
      </div>
    </div>
    <div class="heatwrap">
      <div class="days" aria-hidden="true"><span>dom</span><span></span><span>mar</span><span></span><span>jue</span><span></span><span>sáb</span></div>
      <div class="grid" role="img" aria-label="Mapa de calor de las últimas 53 semanas: ${markedDays} días con películas marcadas, máximo ${maxDay} en un día">${cells}</div>
    </div>
    <div class="months" aria-hidden="true">${monthLabel}</div>
    <div class="legend"><span>menos</span><i></i><i class="l1"></i><i class="l2"></i><i class="l3"></i><span>más</span></div>
  </section>
  <div class="twocol">
    <div class="callout">
      <b>Tu mes más movido fue ${busiestMonth}</b>
      <p>${busiestMonthCount} pelis marcadas ese mes (máximo en un solo día: ${maxDay}). La racha de ${streakMonths} meses seguidos con al menos una marca se corta si te olvidás de marcar.</p>
    </div>
    <section class="recent" aria-label="Últimas marcadas">
      ${recent.slice(0, 4).map((f) => `<figure>${poster(f)}<figcaption><b>${esc(f.title)}</b>${fmtDate(f.markedAt)}</figcaption></figure>`).join('')}
    </section>
  </div>
</main>
</body></html>`;
}

/* ============================================== 03 — hybrid dashboard */
function artboardBoard() {
  const genreBars = genreCounts.slice(0, 6);
  const gmax = genreBars[0][1];
  const decades = decadeCounts;
  const dmax = Math.max(...decades.map((d) => d[1]));
  const topCountry = countryCounts[0];
  const achievements = [
    ['Cinéfilo coreano', `${countryCounts.find(([c]) => c === 'KR')?.[1] ?? 0} pelis de Corea del Sur`, '🌏', 'var(--accent-cyan)'],
    ['Maratón', `${busiestMonthCount} marcas en ${busiestMonth}`, '⚡', '#ffb454'],
    ['Doble función', `${maxDay} pelis marcadas el mismo día`, '🎬', 'var(--accent-violet)'],
    ['100 horas', `${hours} h de cine registradas`, '⏱', '#c08bff'],
  ];

  return `<!doctype html>
<html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Mi filmoteca — Pelis que viste</title><style>${BASE}
.kpis{grid-template-columns:repeat(6,1fr)}
.kpi b{font-size:24px;overflow-wrap:anywhere}
.grid2{display:grid;grid-template-columns:1.25fr 1fr;gap:16px;margin-bottom:16px}
.panel{padding:18px 20px;border-radius:var(--radius);border:1px solid var(--line);background:var(--bg-soft);box-shadow:var(--shadow)}
.panel h2{margin:0 0 14px;font:700 18px/1.2 var(--font-display);display:flex;align-items:center;justify-content:space-between;gap:12px}
.panel h2 span{font:600 12px/1 var(--font-body);color:var(--muted);letter-spacing:.04em;text-transform:uppercase}
.bar{display:grid;grid-template-columns:112px 1fr 34px;gap:12px;align-items:center;margin:0 0 10px}
.bar:last-child{margin-bottom:0}
.bar span{font-size:14px;color:var(--text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.track{height:14px;border-radius:999px;background:rgba(27,38,73,.85);overflow:hidden}
.fill{height:100%;border-radius:999px;background:linear-gradient(90deg,var(--accent),var(--accent-cyan))}
.bar b{font:700 14px/1 var(--font-body);color:var(--muted);text-align:right}
.cols{display:flex;align-items:flex-end;gap:14px;height:150px;padding-top:8px}
.col{flex:1;height:100%;display:flex;flex-direction:column;justify-content:flex-end;align-items:center;gap:6px;min-width:0}
.col i{display:block;width:100%;min-height:3px;border-radius:6px 6px 3px 3px;background:linear-gradient(180deg,var(--accent-violet),color-mix(in srgb,var(--accent-violet) 45%,var(--bg-soft)));border:1px solid color-mix(in srgb,var(--accent-violet) 60%,transparent)}
.col b{font:700 13px/1 var(--font-body);color:var(--text)}
.col span{font:12px/1 var(--font-body);color:var(--muted)}
.ach{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin-bottom:16px}
.ach li{list-style:none}
.ach ul{list-style:none;margin:0;padding:0;display:contents}
.achcard{display:flex;gap:12px;align-items:center;height:100%;padding:14px 16px;border-radius:var(--radius);border:1px solid color-mix(in srgb,var(--tone) 50%,transparent);background:color-mix(in srgb,var(--tone) 12%,var(--bg-soft))}
.achcard em{font-size:26px;font-style:normal;line-height:1}
.achcard b{display:block;font:700 15px/1.2 var(--font-display);color:var(--text)}
.achcard span{display:block;margin-top:2px;font-size:12.5px;color:var(--muted);line-height:1.35}
.library{display:flex;align-items:center;gap:16px;padding:14px 20px;border-radius:var(--radius);border:1px solid var(--line);background:var(--bg-soft);margin-bottom:16px}
.library p{margin:0;font-size:14px;color:var(--muted);flex:0 0 auto}
.library p b{color:var(--text)}
.library .track{flex:1;height:16px}
.library .fill{background:linear-gradient(90deg,var(--accent-cyan),var(--accent))}
.strip{display:grid;grid-template-columns:repeat(8,1fr);gap:12px}
.strip figure{margin:0}
.strip .poster{aspect-ratio:2/3}
.strip figcaption{margin-top:6px;font-size:11.5px;color:var(--muted);line-height:1.3}
@media (max-width:1200px){.kpis{grid-template-columns:repeat(3,1fr)}.grid2{grid-template-columns:1fr}.ach{grid-template-columns:repeat(2,1fr)}.strip{grid-template-columns:repeat(4,1fr)}}
@media (max-width:1100px){.page{padding:0 32px 48px}.topbar{padding:16px 32px}}
</style></head>
<body data-theme="classic">
<div class="backdrop"></div>
<header class="topbar">
  <a class="brand" href="#">CINEMA</a>
  <nav class="nav" aria-label="Principal">
    <a href="#">Dashboard</a><a href="#">Browse</a><a href="#">Library</a><a href="#" aria-current="page">Watched</a><a href="#">Settings</a>
  </nav>
  <span class="user">Rodrigo</span>
</header>
<main class="page">
  <div class="head">
    <div>
      <h1 class="title">Mi filmoteca</h1>
      <p class="sub">${total} pelis marcadas como vistas · promedio TMDB ${avgRating} · orden por fecha de marcado.</p>
    </div>
    <button class="btn">Exportar CSV</button>
  </div>
  <div class="kpis">
    <div class="kpi" style="--tone:var(--accent)"><b>${total}</b><span>Pelis</span><small>${markedDays} días con marcas</small></div>
    <div class="kpi" style="--tone:var(--accent-cyan)"><b>${hours} h</b><span>Horas</span><small>${minutes} min</small></div>
    <div class="kpi" style="--tone:var(--accent-violet)"><b>${esc(genreCounts[0][0])}</b><span>Género top</span><small>${genreCounts[0][1]} pelis</small></div>
    <div class="kpi" style="--tone:#ffb454"><b>${esc(favoriteDecade[0])}</b><span>Década favorita</span><small>${favoriteDecade[1]} pelis</small></div>
    <div class="kpi" style="--tone:#4ade80"><b>${esc(topCountry[0] === 'US' ? 'EE. UU.' : (COUNTRY[topCountry[0]] ?? topCountry[0]))}</b><span>País top</span><small>${topCountry[1]} pelis</small></div>
    <div class="kpi" style="--tone:#c08bff"><b>${avgRating}</b><span>Nota media</span><small>TMDB</small></div>
  </div>
  <div class="library">
    <p><b>41 de ${total}</b> marcadas también están en tu biblioteca</p>
    <div class="track"><div class="fill" style="width:${Math.round((41 / total) * 100)}%"></div></div>
  </div>
  <div class="grid2">
    <section class="panel">
      <h2>Géneros <span>top ${genreBars.length} de ${genreCounts.length}</span></h2>
      ${genreBars.map(([g, n]) => `<div class="bar"><span>${esc(g)}</span><div class="track"><div class="fill" style="width:${Math.round((n / gmax) * 100)}%"></div></div><b>${n}</b></div>`).join('')}
    </section>
    <section class="panel">
      <h2>Década de estreno <span>de ${decades[0][0]} a ${decades[decades.length - 1][0]}</span></h2>
      <div class="cols" role="img" aria-label="Pelis por década de estreno: ${decades.map(([d, n]) => `${d} ${n}`).join(', ')}">
        ${decades.map(([d, n]) => `<div class="col"><b>${n}</b><i style="height:${Math.round((n / dmax) * 100)}%"></i><span>${d}</span></div>`).join('')}
      </div>
    </section>
  </div>
  <ul class="ach" aria-label="Logros">
    ${achievements.map(([t, d, ico, tone]) => `<li class="achcard" style="--tone:${tone}"><em aria-hidden="true">${ico}</em><div><b>${esc(t)}</b><span>${esc(d)}</span></div></li>`).join('')}
  </ul>
  <section class="panel">
    <h2>Lo último que marcaste</h2>
    <div class="strip">
      ${recent.map((f) => `<figure>${poster(f)}<figcaption>${esc(f.title)}<br>${fmtDate(f.markedAt)}</figcaption></figure>`).join('')}
    </div>
  </section>
</main>
</body></html>`;
}

/* ---------------------------------------------------------------- write */
mkdirSync(OUT, { recursive: true });
writeFileSync(resolve(OUT, '01-estanteria-casete.html'), artboardShelfCassette());
writeFileSync(resolve(OUT, '04-estanteria-film.html'), artboardShelfFilm());
writeFileSync(resolve(OUT, '02-heatmap.html'), artboardHeatmap());
writeFileSync(resolve(OUT, '03-filmoteca-kpis.html'), artboardBoard());
writeFileSync(resolve(OUT, 'design.json'), JSON.stringify({
  title: 'Watched — vista de películas vistas',
  brief: 'Vista de películas marcadas como vistas: estantería agrupada por década de estreno (casete en Videoclub, fotograma de film en Classic), KPIs de género, director y actor, y carátula en grande al pinchar. Sin fechas de marcado: la fecha real de visionado no existe.',
  artboards: [
    { file: '01-estanteria-casete.html', title: 'Estantería VHS (Videoclub)', tradeoff: 'Elegida: cintas de VHS en estantes de madera, KPIs tipo etiqueta de precio y lightbox con carátula grande; el objeto es el protagonista.', width: 1440, height: 900 },
    { file: '04-estanteria-film.html', title: 'Estantería de film (Classic)', tradeoff: 'Elegida, tema Classic: los mismos datos como fotogramas de una tira de 35 mm con perforaciones; más sobria y más legible a distancia de TV.', width: 1440, height: 900 },
    { file: '02-heatmap.html', title: 'Heatmap de marcas (alternativa)', tradeoff: 'Alternativa no elegida: mapa de calor de 53 semanas; el eje temporal es cuándo marcaste, no cuándo viste.', width: 1440, height: 900 },
    { file: '03-filmoteca-kpis.html', title: 'Mi filmoteca (alternativa)', tradeoff: 'Alternativa no elegida: dashboard de 6 KPIs con barras de géneros y décadas; completo pero menos objeto.', width: 1440, height: 900 },
  ],
}, null, 2));
console.log(`built 4 artboards · ${total} films · ${hours} h · top genre ${genreCounts[0][0]} (${genreCounts[0][1]}) · director ${topDirector[0]} (${topDirector[1]}) · actor ${topActor[0]} (${topActor[1]})`);
