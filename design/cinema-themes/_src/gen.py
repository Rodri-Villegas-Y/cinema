import json, os, html, sys
sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
import art as bgart
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
os.makedirs(OUT, exist_ok=True)
E = html.escape

I = {
 'play':'<path d="M8 5v14l11-7z" fill="currentColor"/>',
 'download':'<path d="M12 3v12m0 0-5-5m5 5 5-5M4 20h16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
 'clock':'<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 7v5l3 2" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
 'layers':'<path d="m12 3 9 5-9 5-9-5zm-9 9 9 5 9-5M3 16l9 5 9-5" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>',
 'eye':'<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="12" r="3" fill="currentColor"/>',
 'cc':'<rect x="3" y="5" width="18" height="14" rx="3" fill="none" stroke="currentColor" stroke-width="2"/><path d="M10 10.5a2.5 2.5 0 1 0 0 3M17 10.5a2.5 2.5 0 1 0 0 3" fill="none" stroke="currentColor" stroke-width="1.8"/>',
 'check':'<path d="m5 12 5 5 9-10" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>',
 'plus':'<path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"/>',
 'search':'<circle cx="11" cy="11" r="7" fill="none" stroke="currentColor" stroke-width="2"/><path d="m20 20-4-4" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
 'back':'<path d="m15 5-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>',
 'bookmark':'<path d="M6 3h12v18l-6-4-6 4z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>',
 'dots':'<circle cx="5" cy="12" r="2" fill="currentColor"/><circle cx="12" cy="12" r="2" fill="currentColor"/><circle cx="19" cy="12" r="2" fill="currentColor"/>',
 'spark':'<path d="M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2z" fill="currentColor"/>',
 'warn':'<path d="M12 3 2 20h20z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/><path d="M12 10v4m0 3v.5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
 'reset':'<path d="M4 12a8 8 0 1 0 2.4-5.7M4 4v4h4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>',
 'pause':'<path d="M7 5h4v14H7zM13 5h4v14h-4z" fill="currentColor"/>',
 'trash':'<path d="M4 7h16M9 7V4h6v3m-8 0 1 13h8l1-13" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>',
 'x':'<path d="M6 6l12 12M18 6 6 18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>',
 'chevron':'<path d="m6 9 6 6 6-6" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/>',
}
def ic(n, s=18): return f'<svg class="ic" width="{s}" height="{s}" viewBox="0 0 24 24" aria-hidden="true">{I[n]}</svg>'

CSS = r"""
*{box-sizing:border-box}
html{font-size:16px}
body{margin:0;min-height:100vh;font-family:var(--font-body);color:var(--text);background:var(--bg);overflow-x:hidden;line-height:1.4}
body[data-theme=classic]{--bg:#070a17;--bg-soft:#0f1631;--bg-hover:#1b2649;--line:#2b3966;--text:#f2f5ff;--muted:#9fb0d8;--accent:#3b6fe0;--accent-hover:#5b8cff;--accent-cyan:#22d3ee;--accent-violet:#8b5cf6;--focus:#67e8f9;--radius:14px;--shadow:0 18px 40px rgba(0,0,0,.55);--font-body:'Segoe UI','Noto Sans',system-ui,-apple-system,sans-serif;--font-display:var(--font-body);--font-title:var(--font-body);--title-style:normal;--title-color:var(--text);--title-shadow:none;--nav-transform:none;--panel:#0c1226;--panel-text:#f2f5ff;--panel-muted:#9fb0d8;--panel-line:#2b3966;--input-bg:#080d1c;--input-text:#f2f5ff;--card-bg:#0f1631;--card-line:#2b3966;--glow:none;--brand-color:#3b6fe0;--brand-spacing:.28em}
body[data-theme=videoclub]{--bg:#130e22;--bg-soft:#211a38;--bg-hover:#2e2550;--line:#4a3d72;--text:#fbf3e4;--muted:#cfc3e6;--accent:#c8102e;--accent-hover:#e5203f;--focus:#ffd23f;--radius:6px;--shadow:0 14px 30px rgba(0,0,0,.6);--font-body:'Segoe UI','Noto Sans',system-ui,sans-serif;--font-display:Impact,Haettenschweiler,'Arial Narrow Bold','Segoe UI',sans-serif;--font-title:'Brush Script MT','Segoe Script',cursive;--title-style:italic;--title-color:#ff4f6d;--title-shadow:0 0 6px rgba(255,60,100,.9),0 0 22px rgba(255,40,90,.6);--nav-transform:uppercase;--panel:#efe3c8;--panel-text:#2a2018;--panel-muted:#5b4a36;--panel-line:#b9a682;--input-bg:#fffaf0;--input-text:#2a2018;--card-bg:#231b3b;--card-line:#5c4c8a;--glow:0 0 14px rgba(255,60,120,.6);--brand-color:#fff;--brand-spacing:.06em}

/* backdrops */
.backdrop{position:fixed;inset:0;z-index:0;pointer-events:none;overflow:hidden}
.backdrop>*{position:absolute}
body[data-theme=classic] .backdrop{background:radial-gradient(1200px 600px at 15% -10%,rgba(59,111,224,.34),transparent 70%),radial-gradient(900px 500px at 100% 0%,rgba(34,211,238,.2),transparent 65%),radial-gradient(950px 520px at 70% 110%,rgba(139,92,246,.26),transparent 70%),#070a17}
.vc-shelf{display:none}
body[data-theme=videoclub] .backdrop{background:radial-gradient(600px 300px at 60% 0%,rgba(255,200,120,.16),transparent 70%),linear-gradient(180deg,#1a1230,#130e22 60%)}
body[data-theme=videoclub] .vc-shelf{display:block;top:0;bottom:0;width:140px;opacity:.75;
  background:
   repeating-linear-gradient(180deg,transparent 0 118px,#3a2314 118px 132px),
   repeating-linear-gradient(90deg,#b01c2e 0 16px,#1d3f8a 16px 30px,#e8a92e 30px 42px,#1b1b1b 42px 46px,#5e2a86 46px 62px,#2c7a5a 62px 74px,#d9d2bd 74px 86px,#18295c 86px 100px);
  -webkit-mask-image:linear-gradient(90deg,#000,rgba(0,0,0,.25));mask-image:linear-gradient(90deg,#000,rgba(0,0,0,.25))}
body[data-theme=videoclub] .vc-shelf.l{left:0}
body[data-theme=videoclub] .vc-shelf.r{right:0;transform:scaleX(-1)}
.vc-sign{display:none}
body[data-theme=videoclub] .vc-sign{display:block;right:190px;top:78px;padding:6px 22px;border:3px solid #ff3f6c;border-radius:12px;color:#ffe3ea;font:italic 700 34px/1 Impact,'Arial Narrow Bold',sans-serif;letter-spacing:.06em;text-shadow:0 0 6px #ff3f6c,0 0 18px #ff1f55;box-shadow:0 0 18px #ff1f55,inset 0 0 14px rgba(255,31,85,.6);transform:rotate(-2deg)}
body[data-theme=videoclub] .vc-sign.tag{right:auto;left:18px;top:520px;font-size:18px;border-color:#ffd23f;color:#fff6d0;text-shadow:0 0 6px #ffb800;box-shadow:0 0 12px #ffb800;transform:rotate(-6deg)}

.page{position:relative;z-index:1;padding:0 64px 48px}
body[data-theme=videoclub] .page{padding:0 160px 48px}

/* topbar */
.topbar{position:relative;z-index:2;display:flex;align-items:center;gap:40px;padding:16px 64px;border-bottom:1px solid var(--line);background:linear-gradient(180deg,rgba(0,0,0,.7),rgba(0,0,0,.25))}
body[data-theme=videoclub] .topbar{background:#0d0919;border-bottom:3px solid #c8102e}
.brand{font:800 28px/1 var(--font-display);color:var(--brand-color);letter-spacing:var(--brand-spacing);text-decoration:none;text-shadow:var(--glow)}
body[data-theme=videoclub] .brand{font-size:34px;display:flex;align-items:center;gap:12px}
body[data-theme=videoclub] .brand::before{content:"";width:44px;height:22px;background:repeating-linear-gradient(180deg,#ff3b3b 0 4px,transparent 4px 6px,#ff9a1f 6px 10px,transparent 10px 12px,#ffd23f 12px 16px,transparent 16px 22px)}
.nav{display:flex;gap:8px}
.nav a{color:var(--muted);text-decoration:none;padding:8px 18px;border-radius:999px;font:600 17px/1.2 var(--font-display);text-transform:var(--nav-transform);border:1px solid transparent}
body[data-theme=videoclub] .nav a{font-size:22px;letter-spacing:.03em;border-radius:6px}
.nav a[aria-current=page]{color:var(--text);border-color:var(--accent);background:color-mix(in srgb,var(--accent) 22%,transparent);box-shadow:var(--glow)}
.nav a:hover{color:var(--text);background:var(--bg-hover)}
.user{margin-left:auto;display:flex;align-items:center;gap:16px;color:var(--muted);font-size:15px}
a:focus-visible,button:focus-visible,input:focus-visible,select:focus-visible,summary:focus-visible,[tabindex]:focus-visible{outline:3px solid var(--focus);outline-offset:3px}

/* buttons */
.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;padding:9px 18px;border-radius:999px;border:1px solid var(--line);background:var(--bg-soft);color:var(--text);font:600 15px/1.2 var(--font-body);cursor:pointer;white-space:nowrap}
body[data-theme=videoclub] .btn{border-radius:6px}
.btn:hover{background:var(--bg-hover)}
.btn--primary{background:var(--accent);border-color:var(--accent);color:#fff;box-shadow:var(--glow)}
.btn--primary:hover{background:var(--accent-hover)}
.btn--ghost{background:transparent}
.btn--danger{background:#8f0b14;border-color:#c8102e;color:#fff}
.btn--icon{width:38px;height:38px;padding:0;border-radius:999px}
.btn--lg{padding:13px 26px;font-size:17px}
.btn[aria-pressed=true]{border-color:var(--accent);color:var(--text);background:color-mix(in srgb,var(--accent) 22%,transparent)}

/* screen header */
.head{display:flex;align-items:flex-end;justify-content:space-between;gap:24px;margin:28px 0 18px}
.title{margin:0;font:700 46px/1.05 var(--font-title);font-style:var(--title-style);color:var(--title-color);text-shadow:var(--title-shadow)}
body[data-theme=videoclub] .title{font-size:64px;font-weight:400}
.sub{margin:6px 0 0;color:var(--muted);font-size:16px}
body[data-theme=videoclub] .sub{font-style:italic;color:#f1e6cf}

/* status tiles */
.tiles{display:grid;grid-template-columns:repeat(5,1fr);gap:14px;margin-bottom:18px}
.tile{display:flex;align-items:center;gap:14px;padding:14px 18px;border-radius:var(--radius);border:1px solid var(--tone,var(--line));background:var(--bg-soft);color:var(--text);text-align:left;cursor:pointer;font:inherit;box-shadow:inset 0 0 22px color-mix(in srgb,var(--tone) 22%,transparent)}
.tile[aria-pressed=true]{outline:2px solid var(--tone);outline-offset:2px}
.tile .ic{width:30px;height:30px;color:var(--tone)}
.tile b{display:block;font:700 26px/1.1 var(--font-display)}
.tile span{font-size:14px;color:var(--muted)}
body[data-theme=videoclub] .tile{background:color-mix(in srgb,var(--tone) 30%,#1a1330);border-width:2px}
body[data-theme=videoclub] .tile span{text-transform:uppercase;font:700 14px/1 var(--font-display);letter-spacing:.04em;color:#f1e6cf}
.t-ready{--tone:var(--accent-cyan)}.t-busy{--tone:var(--accent-violet)}.t-subs{--tone:var(--accent)}.t-lib{--tone:var(--muted)}.t-watch{--tone:#c08bff}

/* filter panel */
.filters{display:grid;gap:14px 16px;align-items:end;padding:16px 20px;border-radius:var(--radius);background:var(--panel);border:1px solid var(--panel-line);color:var(--panel-text);margin-bottom:14px;backdrop-filter:blur(6px)}
body[data-theme=videoclub] .filters{box-shadow:0 6px 0 rgba(0,0,0,.35);background-image:linear-gradient(180deg,rgba(255,255,255,.25),transparent)}
.field{display:flex;flex-direction:column;gap:6px;min-width:0}
.field label,.field .lbl{font:700 12px/1 var(--font-body);letter-spacing:.09em;text-transform:uppercase;color:var(--panel-muted)}
.inp{height:42px;padding:0 12px;border-radius:calc(var(--radius) - 4px);border:1px solid var(--panel-line);background:var(--input-bg);color:var(--input-text);font:15px var(--font-body);display:flex;align-items:center;gap:8px;min-width:0}
.inp .ph{color:var(--panel-muted);opacity:.85}
.inp .chip{background:var(--accent);color:#fff;border-radius:999px;padding:2px 10px;font-size:13px;font-weight:600;white-space:nowrap}
.range{display:flex;align-items:center;gap:8px}
.range .inp{width:100%}
.chips{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:0 0 14px}
.fchip{display:inline-flex;align-items:center;gap:6px;padding:5px 8px 5px 12px;border-radius:999px;background:var(--bg-soft);border:1px solid var(--line);font-size:14px;color:var(--text)}
.fchip button{border:0;background:transparent;color:var(--muted);font-size:16px;cursor:pointer;padding:0 4px;border-radius:999px}
.linkbtn{border:0;background:none;color:var(--focus);font:600 14px var(--font-body);cursor:pointer;text-decoration:underline}
.resbar{display:flex;align-items:center;justify-content:space-between;color:var(--muted);font-size:15px;margin:4px 0 14px}
.urlnote{font:13px ui-monospace,Consolas,monospace;color:var(--muted);background:rgba(0,0,0,.45);border:1px dashed var(--line);border-radius:8px;padding:6px 10px}

/* badges */
.badges{display:flex;flex-wrap:wrap;gap:6px}
.badge{display:inline-flex;align-items:center;gap:5px;padding:3px 10px;border-radius:999px;font:700 11.5px/1.3 var(--font-body);letter-spacing:.04em;text-transform:uppercase;white-space:nowrap;color:var(--text);background:color-mix(in srgb,var(--badge-tone,var(--muted)) 16%,transparent);border:1px solid color-mix(in srgb,var(--badge-tone,var(--muted)) 62%,transparent)}
.badge .ic{width:13px;height:13px;color:var(--badge-tone,var(--muted))}
.b-muted{--badge-tone:var(--muted)}
.b-lib{--badge-tone:var(--muted)}
.b-ready{--badge-tone:var(--accent-cyan)}
.b-busy{--badge-tone:var(--accent-violet)}
.b-subs{--badge-tone:var(--accent)}
.b-ai{--badge-tone:var(--accent-violet)}
.b-watch{--badge-tone:#c08bff}
.b-warn{--badge-tone:#ffb454}
.b-err{--badge-tone:#ff5d73}

/* progress */
.prog{display:flex;flex-direction:column;gap:4px}
.bar{height:8px;border-radius:999px;background:rgba(255,255,255,.12);overflow:hidden;border:1px solid rgba(255,255,255,.08)}
.bar>i{display:block;height:100%;border-radius:999px;background:linear-gradient(90deg,var(--accent-violet),var(--accent-cyan))}
.bar.stalled>i{background:repeating-linear-gradient(45deg,#a86a10 0 6px,#7a4c0c 6px 12px)}
.prog small{font-size:12.5px;color:var(--muted);display:flex;justify-content:space-between;gap:8px}

/* grids + cards */
.grid{display:grid;gap:18px}
.g5{grid-template-columns:repeat(5,1fr)}
.g6{grid-template-columns:repeat(6,1fr)}
.mcard{position:relative;display:flex;flex-direction:column;border-radius:var(--radius);background:var(--card-bg);border:1px solid var(--card-line);overflow:hidden;box-shadow:var(--shadow)}
body[data-theme=videoclub] .mcard{border-width:2px;box-shadow:4px 4px 0 rgba(0,0,0,.5)}
.mcard:hover{border-color:var(--accent)}
.mcard .poster{aspect-ratio:2/3;position:relative}
.g5 .mcard .poster{aspect-ratio:3/4}
.mcard .body{padding:10px 12px 12px;display:flex;flex-direction:column;gap:8px;flex:1}
.mcard h3{margin:0;font:700 15.5px/1.25 var(--font-body);color:var(--text)}
.mcard .meta{font-size:13px;color:var(--muted);margin-top:-4px}
.mcard .acts{display:flex;gap:8px;margin-top:auto;align-items:center}
.mcard .acts .btn{padding:7px 14px;font-size:14px}
.mcard .acts .btn--icon{width:34px;height:34px;padding:0;margin-left:auto}
.toggle{position:absolute;top:8px;right:8px;z-index:2;width:38px;height:38px;border-radius:999px;display:grid;place-items:center;border:2px solid rgba(255,255,255,.8);background:rgba(0,0,0,.6);color:#fff;cursor:pointer}
.toggle[aria-pressed=true]{background:#1f9d5a;border-color:#c9f7d4}
.watched{position:absolute;top:8px;left:8px;z-index:2;display:inline-flex;align-items:center;gap:5px;padding:4px 9px;border-radius:999px;background:rgba(20,10,35,.85);border:1px solid #c08bff;color:#ead9ff;font:700 12px var(--font-body)}
.watched .ic{width:14px;height:14px}

/* poster art */
.art{position:absolute;inset:0;display:flex;flex-direction:column;justify-content:flex-end;padding:12px;overflow:hidden}
.art::after{content:"";position:absolute;inset:0;background:linear-gradient(180deg,transparent 45%,rgba(0,0,0,.55));pointer-events:none}
.art .pt{position:relative;z-index:1;font:900 22px/1 Impact,'Arial Narrow Bold',sans-serif;letter-spacing:.02em;text-transform:uppercase;color:#fff;text-shadow:0 2px 10px rgba(0,0,0,.7)}
.art .pk{position:relative;z-index:1;font:600 13px/1.2 'Malgun Gothic','Segoe UI',sans-serif;color:rgba(255,255,255,.85);margin-top:4px}
.art .shape{position:absolute}

/* pager */
.pager{display:flex;justify-content:center;align-items:center;gap:10px;margin-top:22px;color:var(--muted)}
.pager .btn[aria-current=page]{background:var(--accent);border-color:var(--accent);color:#fff}

/* detail */
.hero{position:relative;display:grid;grid-template-columns:300px 1fr;gap:40px;padding:34px 0 10px}
.hero .poster{position:relative;aspect-ratio:2/3;border-radius:var(--radius);overflow:hidden;box-shadow:var(--shadow);border:1px solid var(--card-line)}
.dt{margin:0;font:800 44px/1.05 var(--font-display);color:var(--text)}
body[data-theme=videoclub] .dt{font-weight:400;font-size:54px;letter-spacing:.02em}
.orig{margin:6px 0 0;color:var(--muted);font-size:16px}
.orig b{color:var(--text);font-weight:600}
.facts{display:flex;flex-wrap:wrap;gap:6px 18px;margin:14px 0 0;padding:0;list-style:none;color:var(--text);font-size:16px}
.facts li{display:flex;align-items:center;gap:6px}
.facts li+li::before{content:"";width:4px;height:4px;border-radius:50%;background:var(--muted);margin-right:12px}
.genres{display:flex;gap:8px;margin-top:12px}
.genres span{padding:4px 12px;border-radius:999px;border:1px solid var(--line);font-size:14px;color:var(--muted)}
.credit{margin-top:14px;font-size:15px;color:var(--muted)}
.credit a{color:var(--text);font-weight:600}
.syn{margin-top:16px;max-width:760px}
.syn p{margin:0;font-size:17px;line-height:1.6;color:var(--text)}
.syn p.clamp{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.syn .linkbtn{margin-top:6px}
.dacts{display:flex;flex-wrap:wrap;gap:12px;margin-top:22px;align-items:center}
.note{font-size:13px;color:var(--muted)}
.proposal{display:inline-block;margin-left:6px;padding:1px 7px;border-radius:4px;background:#ffd23f;color:#201600;font:700 11px var(--font-body);letter-spacing:.05em;text-transform:uppercase;vertical-align:middle}
.sec{margin-top:30px}
.sec h2{margin:0 0 14px;font:700 22px/1.2 var(--font-display);color:var(--text)}
body[data-theme=videoclub] .sec h2{font-weight:400;font-size:28px;text-transform:uppercase}
.cast{display:grid;grid-template-columns:repeat(7,1fr);gap:16px}
.person{display:flex;flex-direction:column;align-items:center;text-align:center;gap:8px;color:var(--text);text-decoration:none;padding:10px;border-radius:var(--radius)}
.person:hover{background:var(--bg-hover)}
.avatar{width:92px;height:92px;border-radius:50%;display:grid;place-items:center;font:700 26px var(--font-body);color:#fff;border:2px solid var(--card-line);box-shadow:var(--shadow)}
.person b{font-size:14.5px}
.person span{font-size:13px;color:var(--muted)}
.crumb{display:flex;align-items:center;gap:6px;color:var(--muted);font-size:14px;margin-top:18px}

/* dialog */
.scrim{position:fixed;inset:0;z-index:5;background:rgba(0,0,0,.66);display:grid;place-items:center}
.dialog{width:620px;border-radius:calc(var(--radius) + 4px);background:var(--bg-soft);border:1px solid var(--line);box-shadow:0 30px 80px rgba(0,0,0,.8);padding:26px 28px;color:var(--text)}
body[data-theme=videoclub] .dialog{background:#efe3c8;color:#2a2018;border:3px solid #c8102e;--muted:#5b4a36;--line:#b9a682}
.dialog h2{margin:0 0 6px;font:700 24px/1.2 var(--font-display)}
.dialog p{margin:0 0 16px;color:var(--muted);font-size:15px}
.opt{display:grid;grid-template-columns:26px 1fr auto;gap:10px;align-items:start;padding:12px 14px;border:1px solid var(--line);border-radius:var(--radius);margin-bottom:10px;cursor:pointer}
.opt input{width:20px;height:20px;margin-top:2px;accent-color:var(--accent)}
.opt b{display:block;font-size:16px}
.opt small{display:block;color:var(--muted);font-size:13.5px;margin-top:2px}
.opt .size{font:600 14px var(--font-body);color:var(--muted)}
.opt.keep{border-color:rgba(192,139,255,.7);background:rgba(192,139,255,.08)}
.summary{margin:14px 0 18px;padding:10px 14px;border-radius:10px;background:rgba(0,0,0,.25);font-size:14px}
body[data-theme=videoclub] .summary{background:rgba(0,0,0,.07)}
.dfoot{display:flex;justify-content:flex-end;gap:10px}

/* settings */
.set{display:grid;grid-template-columns:1fr;gap:20px;max-width:1160px}
.panel{padding:22px 24px;border-radius:var(--radius);background:var(--panel);border:1px solid var(--panel-line);color:var(--panel-text)}
.panel h2{margin:0 0 4px;font:700 21px/1.2 var(--font-display)}
.panel>p{margin:0 0 16px;color:var(--panel-muted);font-size:15px}
.themes{display:grid;grid-template-columns:repeat(2,1fr);gap:18px;border:0;padding:0;margin:0}
.themes legend{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
.tcard{display:flex;flex-direction:column;border-radius:var(--radius);border:2px solid var(--panel-line);overflow:hidden;cursor:pointer;background:var(--input-bg);color:var(--input-text)}
.tcard:has(input:checked){border-color:var(--accent);box-shadow:0 0 0 3px color-mix(in srgb,var(--accent) 40%,transparent)}
.tcard:has(input:focus-visible){outline:3px solid var(--focus);outline-offset:3px}
.tcard input{position:absolute;opacity:0}
.mini{height:170px;position:relative;overflow:hidden}
.tcard .tb{display:flex;align-items:center;justify-content:space-between;gap:10px;padding:12px 14px}
.tcard .tb b{font-size:16px}
.tcard .tb small{display:block;font-size:13px;opacity:.8}
.radio{width:22px;height:22px;border-radius:50%;border:2px solid currentColor;display:grid;place-items:center;flex:none}
.tcard:has(input:checked) .radio::after{content:"";width:11px;height:11px;border-radius:50%;background:var(--accent)}
.rows{display:grid;grid-template-columns:1fr 1fr;gap:16px 22px}
.slot{grid-column:span 1}

/* player */
.player{position:relative;z-index:1;height:900px;overflow:hidden;background:radial-gradient(ellipse at 60% 45%,#3a3326,#14110c 55%,#000)}
.frame{position:absolute;inset:0;background:
 radial-gradient(160px 220px at 64% 52%,rgba(240,200,140,.35),transparent 70%),
 linear-gradient(90deg,rgba(0,0,0,.0),rgba(0,0,0,.4)),
 repeating-linear-gradient(90deg,transparent 0 120px,rgba(255,255,255,.03) 120px 124px)}
.ptop{position:absolute;left:0;right:0;top:0;display:flex;align-items:center;gap:20px;padding:22px 40px;background:linear-gradient(180deg,rgba(0,0,0,.85),transparent)}
.ptop .ptitle{font:700 22px var(--font-body);color:#fff}
.ptop .ptitle small{display:block;font:400 14px var(--font-body);color:#d9d9e3}
.pbot{position:absolute;left:0;right:0;bottom:0;padding:26px 40px 30px;background:linear-gradient(0deg,rgba(0,0,0,.9),transparent)}
.seek{height:8px;border-radius:999px;background:rgba(255,255,255,.25);position:relative;margin-bottom:18px}
.seek i{position:absolute;left:0;top:0;bottom:0;width:38%;border-radius:999px;background:var(--accent)}
.seek b{position:absolute;left:38%;top:50%;width:18px;height:18px;margin:-9px 0 0 -9px;border-radius:50%;background:#fff}
.pctl{display:flex;align-items:center;gap:14px;color:#fff}
.pctl .time{font:600 16px var(--font-body);margin-left:6px}
.pctl .sp{flex:1}
.callout{position:absolute;z-index:3;max-width:300px;padding:10px 14px;border-radius:10px;background:#ffd23f;color:#201600;font:600 14px/1.35 var(--font-body);box-shadow:0 8px 24px rgba(0,0,0,.5)}
.callout::before{content:"";position:absolute;width:12px;height:12px;background:#ffd23f;transform:rotate(45deg)}
.callout.up::before{top:-6px;left:26px}


.bg{position:absolute;inset:0;display:none}.bg svg{width:100%;height:100%;display:block}
body[data-theme=videoclub] .bg-vc{display:block}
body[data-theme=videoclub] .backdrop{background:none}
body[data-theme=videoclub] .page{padding:0 180px 48px}
/* ---- 08 detail actions proposal: statuses, release cards and menus ---- */
.act08{padding-bottom:20px}
.act08 .head{margin:6px 0 10px;align-items:baseline}
.act08 .title{font-size:24px}
.act08 .sub{font-size:13px;margin-top:1px;line-height:1.35}
.actgrid{display:grid;grid-template-columns:1fr 1fr;gap:16px;margin-bottom:14px}
.actpanel{padding:10px 14px}
.actpanel h2{display:flex;align-items:center;gap:8px;margin:0 0 2px;font:700 17px/1.2 var(--font-display)}
.act08 .panel .proposal{margin-left:0}
.actpanel .pnote{margin:0 0 8px;font-size:12.5px;line-height:1.35;color:var(--panel-muted)}
.availrow{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-bottom:8px}
.chip-outline{background:transparent}
.stsep{color:var(--panel-muted);font-size:12px}
.stgroups{display:flex;flex-direction:column;gap:2px}
.strow{display:grid;grid-template-columns:88px 1fr;gap:8px;align-items:center;padding:5px 0;border-top:1px solid color-mix(in srgb,var(--panel-line) 55%,transparent)}
.strow:first-child{border-top:0}
.stlabel{font:700 10.5px/1.2 var(--font-body);letter-spacing:.08em;text-transform:uppercase;color:var(--panel-muted)}
.sttone{display:flex;flex-wrap:wrap;align-items:center;gap:6px}
.actprog{display:flex;flex-direction:column;gap:2px;min-width:170px;max-width:230px;flex:1 1 170px}
.vbar>i{background:var(--accent-violet)}
body[data-theme=videoclub] .vbar>i{background:repeating-linear-gradient(90deg,#c8102e 0 8px,#e5203f 8px 10px)}
.actprog small{font-size:11px;color:var(--panel-muted);display:flex;justify-content:space-between;gap:6px}
.relcards{display:flex;flex-direction:column;gap:5px}
.relcard{position:relative;display:block;padding:6px 10px;border-radius:12px;border:2px solid var(--panel-line);background:color-mix(in srgb,var(--panel-text) 5%,var(--panel));color:var(--panel-text);cursor:pointer}
.relcard input{position:absolute;opacity:0;width:1px;height:1px}
.relcard:has(input:checked){border-color:var(--accent);box-shadow:0 0 0 3px color-mix(in srgb,var(--accent) 35%,transparent)}
.relcard:has(input:focus-visible){outline:3px solid var(--focus);outline-offset:2px}
.relcard.disabled{cursor:default;border-color:color-mix(in srgb,var(--panel-line) 70%,transparent);background:color-mix(in srgb,var(--panel-text) 2%,var(--panel))}
.relmain{display:block;min-width:0}
.relline{display:flex;align-items:center;gap:6px 10px;flex-wrap:wrap}
.relline+.relline{margin-top:3px}
.relq{font:700 15px/1.25 var(--font-body);color:var(--panel-text)}
.relmeta{font:600 12.5px/1.25 var(--font-body);font-variant-numeric:tabular-nums;color:var(--panel-muted);white-space:nowrap}
.reltags{display:flex;gap:4px;flex-wrap:wrap}
.tag{display:inline-flex;align-items:center;padding:1px 7px;border-radius:999px;border:1px solid var(--panel-line);background:color-mix(in srgb,var(--panel-line) 18%,transparent);color:var(--panel-text);font:700 10.5px/1.4 var(--font-body);letter-spacing:.03em;text-transform:uppercase;white-space:nowrap}
.relname{flex:1 1 160px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--panel-muted);font:12px/1.3 ui-monospace,Consolas,monospace}
.relnote{display:block;margin-top:3px;font-size:11.5px;line-height:1.3;color:var(--panel-muted);font-style:italic}
.relcard.disabled .relq,.relcard.disabled .relmeta,.relcard.disabled .relname{color:var(--panel-muted)}
.relfoot{display:flex;align-items:center;justify-content:space-between;gap:10px;margin-top:6px}
.relsum{font-size:12px;color:var(--panel-muted)}
.relfoot .btns{display:flex;gap:8px;flex:0 0 auto}
.relfoot .btn{padding:6px 12px;font-size:13.5px;min-height:32px}
.mhead{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;flex-wrap:wrap;margin-bottom:6px}
.mhead>div:first-child{flex:1 1 380px;min-width:0}
.mhead .pnote{margin-bottom:0}
.act-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.act-row .btn{padding:7px 13px;font-size:13px;min-height:34px}
.mcols{display:grid;grid-template-columns:1fr 1fr;gap:18px}
.ddwrap{min-width:0}
.ddbtn{gap:8px;padding:6px 12px;font-size:13.5px;min-height:34px}
.ddbtn .chev{display:inline-flex;color:currentColor;opacity:.85}
.ddbtn .chev .ic{width:15px;height:15px}
.ddbtn.open .chev{transform:rotate(180deg)}
.ddpanel{list-style:none;margin:5px 0 0;padding:4px;max-width:420px;border-radius:12px;background:var(--panel);border:1px solid var(--panel-line);box-shadow:var(--shadow);color:var(--panel-text)}
.ddopt{display:flex;align-items:center;gap:8px;width:100%;min-height:48px;padding:0 10px;border:0;border-radius:8px;background:transparent;color:var(--panel-text);font:600 14px/1.25 var(--font-body);text-align:left;cursor:pointer}
.ddopt:hover,.ddopt:focus-visible{background:color-mix(in srgb,var(--panel-text) 10%,transparent)}
.ddopt.active{background:color-mix(in srgb,var(--accent) 24%,transparent)}
.ddopt .ck{display:inline-flex;width:18px;flex:0 0 18px;color:var(--panel-text)}
.ddopt .ck .ic{width:17px;height:17px}
.ddopt .ck.empty{visibility:hidden}
.ddhint{margin:5px 2px 0;font-size:11.5px;color:var(--panel-muted)}
/* ---- Videoclub components: chunky print buttons, VHS-case cards, sticker badges ---- */
body[data-theme=videoclub] .btn{border-radius:4px;border:2px solid #0b0716;box-shadow:3px 3px 0 #0b0716;font:400 17px/1.1 var(--font-display);text-transform:uppercase;letter-spacing:.05em;background:#fbf3e4;color:#1d1530}
body[data-theme=videoclub] .btn:hover{background:#ffd23f}
body[data-theme=videoclub] .btn:active{transform:translate(2px,2px);box-shadow:1px 1px 0 #0b0716}
body[data-theme=videoclub] .btn--primary{background:#c8102e;color:#fff}
body[data-theme=videoclub] .btn--primary:hover{background:#e5203f}
body[data-theme=videoclub] .btn--danger{background:#c8102e;color:#fff}
body[data-theme=videoclub] .btn--ghost{background:#1d1530;color:#fbf3e4;border-color:#fbf3e4;box-shadow:3px 3px 0 #000}
body[data-theme=videoclub] .btn[aria-pressed=true]{background:#23854a;color:#fff}
body[data-theme=videoclub] .user .btn{font-size:15px}
body[data-theme=videoclub] .mcard{border:3px solid #0b0716;border-radius:4px;box-shadow:6px 6px 0 #0b0716;background:#f4ead2}
body[data-theme=videoclub] .mcard:hover{border-color:#ffd23f}
body[data-theme=videoclub] .mcard .body{background:#f4ead2;color:#2a2018;position:relative;padding-top:16px}
body[data-theme=videoclub] .mcard .body::before{content:"";position:absolute;left:0;right:0;top:0;height:6px;background:linear-gradient(90deg,#ff3b3b 0 33%,#ff9a1f 33% 66%,#ffd23f 66%)}
body[data-theme=videoclub] .mcard h3{color:#1d1530;font:400 18px/1.1 var(--font-display);text-transform:uppercase;letter-spacing:.02em}
body[data-theme=videoclub] .mcard .meta,body[data-theme=videoclub] .prog small{color:#5b4a36}
body[data-theme=videoclub] .badge{--badge-tone:currentColor;border-radius:3px;border:2px solid #0b0716;font:400 13px/1.2 var(--font-display);text-transform:uppercase;letter-spacing:.04em;color:#fff;background:#6a6478}
body[data-theme=videoclub] .b-lib{background:#3c3456}
body[data-theme=videoclub] .b-ready{background:#23854a}
body[data-theme=videoclub] .b-busy{background:#c86a0a;color:#201600}
body[data-theme=videoclub] .b-subs{background:#2550b0}
body[data-theme=videoclub] .b-ai{background:#7a2fb0}
body[data-theme=videoclub] .b-watch{background:#7a2fb0}
body[data-theme=videoclub] .b-warn{background:#ffd23f;color:#201600}
body[data-theme=videoclub] .b-err{background:#c8102e}
body[data-theme=videoclub] .b-muted{background:#ddd2b8;color:#2a2018}
body[data-theme=videoclub] .bar{border-radius:0;height:12px;border:2px solid #0b0716;background:#ddd2b8}
body[data-theme=videoclub] .bar>i{border-radius:0;background:repeating-linear-gradient(90deg,#c8102e 0 8px,#e5203f 8px 10px)}
body[data-theme=videoclub] .toggle{border-radius:50%;border:3px solid #0b0716;background:#ffd23f;color:#0b0716;box-shadow:2px 2px 0 #0b0716}
body[data-theme=videoclub] .toggle[aria-pressed=true]{background:#2f9e5a;color:#fff}
body[data-theme=videoclub] .watched{border-radius:3px;border:2px solid #0b0716;background:#ffd23f;color:#201600;font:400 13px var(--font-display);text-transform:uppercase;transform:rotate(-4deg)}
body[data-theme=videoclub] .inp{border-radius:3px;border:2px solid #5b4a36;box-shadow:inset 2px 2px 0 rgba(0,0,0,.08)}
body[data-theme=videoclub] .filters,body[data-theme=videoclub] .panel{border:3px solid #0b0716;border-radius:4px;box-shadow:6px 6px 0 rgba(0,0,0,.55)}
body[data-theme=videoclub] .tile{border:3px solid #0b0716;border-radius:4px;box-shadow:5px 5px 0 #0b0716;background:var(--tone)}
body[data-theme=videoclub] .tile .ic{color:#fff}
body[data-theme=videoclub] .tile span,body[data-theme=videoclub] .tile b{color:#fff;text-shadow:2px 2px 0 rgba(0,0,0,.45)}
body[data-theme=videoclub] .t-ready{--tone:#23854a}body[data-theme=videoclub] .t-busy{--tone:#c86a0a}body[data-theme=videoclub] .t-subs{--tone:#2550b0}body[data-theme=videoclub] .t-lib{--tone:#3c3456}body[data-theme=videoclub] .t-watch{--tone:#7a2fb0}
body[data-theme=videoclub] .fchip{border-radius:3px;border:2px solid #0b0716;background:#fbf3e4;color:#1d1530;font-weight:700}
body[data-theme=videoclub] .genres span{border-radius:3px;border:2px solid #fbf3e4;color:#fbf3e4;font:400 15px var(--font-display);text-transform:uppercase}
body[data-theme=videoclub] .avatar{border:3px solid #0b0716;box-shadow:4px 4px 0 #0b0716}

/* artboard-only theme switch */
.switch{position:fixed;left:16px;bottom:16px;z-index:10;display:flex;align-items:center;gap:6px;padding:6px;border-radius:999px;background:rgba(0,0,0,.82);border:1px solid #444;color:#ddd;font:600 13px 'Segoe UI',system-ui,sans-serif}
.switch span{padding:0 8px 0 6px}
.switch button{border:1px solid #555;background:#1c1c24;color:#eee;border-radius:999px;padding:6px 12px;font:600 13px 'Segoe UI',system-ui,sans-serif;cursor:pointer}
.switch button[aria-pressed=true]{background:#fff;color:#000}
@media (prefers-reduced-motion:no-preference){
 body[data-theme=videoclub] .vc-sign{animation:flick 6s infinite}
 @keyframes flick{0%,92%,100%{opacity:1}93%{opacity:.55}95%{opacity:1}96%{opacity:.7}}
 .mcard{transition:border-color .15s}
 .relcard,.ddopt,.ddbtn,.ddbtn .chev,.badge{transition:border-color .15s,background-color .15s,transform .15s}
}
"""

SWITCH_JS = """
<script>
(function(){
 var btns=document.querySelectorAll('.switch button');
 function set(t){document.body.dataset.theme=t;btns.forEach(function(b){b.setAttribute('aria-pressed',String(b.dataset.t===t))});
  document.querySelectorAll('.tcard input').forEach(function(r){r.checked=(r.value===t)});}
 btns.forEach(function(b){b.addEventListener('click',function(){set(b.dataset.t)})});
 document.querySelectorAll('.tcard input').forEach(function(r){r.addEventListener('change',function(){set(r.value)})});
 document.querySelectorAll('[data-more]').forEach(function(b){b.addEventListener('click',function(){var p=document.getElementById(b.getAttribute('aria-controls'));var open=b.getAttribute('aria-expanded')==='true';b.setAttribute('aria-expanded',String(!open));p.classList.toggle('clamp',open);b.textContent=open?'Show more':'Show less';})});
 document.querySelectorAll('.toggle').forEach(function(b){b.addEventListener('click',function(){var on=b.getAttribute('aria-pressed')==='true';b.setAttribute('aria-pressed',String(!on));b.setAttribute('aria-label',(on?'Add ':'Remove ')+b.dataset.title+(on?' to library':' from library'));b.innerHTML=on?b.dataset.plus:b.dataset.check;})});
 document.querySelectorAll('[data-watch]').forEach(function(b){b.addEventListener('click',function(){var on=b.getAttribute('aria-pressed')==='true';b.setAttribute('aria-pressed',String(!on));b.lastChild.textContent=on?' Mark as watched':' Watched';})});
 document.querySelectorAll('.opt input').forEach(function(c){c.addEventListener('change',upd)});
 function upd(){var s=document.getElementById('sum');if(!s)return;var v=document.getElementById('o-video').checked,d=document.getElementById('o-dl').checked,a=document.getElementById('o-ai').checked;
  var del=[];if(v)del.push('video (2.3 GB)');if(d)del.push('downloaded subtitles');if(a)del.push('AI subtitles');
  var keep=[];if(!d)keep.push('downloaded subtitles');if(!a)keep.push('AI subtitles');
  s.textContent=(del.length?'Deletes: '+del.join(', ')+'. ':'Deletes nothing on disk. ')+(keep.length?'Keeps: '+keep.join(', ')+' \\u2014 reused if you add the movie again.':'');}
 upd();
})();
</script>
"""

def page(title, theme, body, nav='Library'):
    navs = ''.join(f'<a href="#" {"aria-current=page" if n==nav else ""}>{n}</a>' for n in ['Dashboard','Browse','Library','Settings'])
    sw = ''.join(f'<button type="button" data-t="{t}" aria-pressed="{str(t==theme).lower()}">{l}</button>' for t,l in [('classic','Classic'),('videoclub','Videoclub')])
    return f'''<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{E(title)} — Cinema themes</title><style>{CSS}</style></head>
<body data-theme="{theme}">
<div class="backdrop" aria-hidden="true"><div class="bg bg-vc">{{VC}}</div></div>
<header class="topbar"><a class="brand" href="#">CINEMA</a><nav class="nav" aria-label="Main">{navs}</nav><div class="user">Signed in as admin <button class="btn btn--ghost" type="button">Log out</button></div></header>
{body}
<div class="switch" role="group" aria-label="Artboard only: preview theme"><span>Preview theme</span>{sw}</div>
{SWITCH_JS}
</body></html>'''.replace('{VC}',bgart.videoclub_svg())

# ---- movies -------------------------------------------------------------
M = [
 dict(t='Parásitos', k='기생충', y=2019, rt='2 h 12 min', c=('#2b4a3a','#0d1a14'), s='win', st='ready', subs='ready', w=True),
 dict(t='Oldboy', k='올드보이', y=2003, rt='2 h', c=('#6b1010','#120404'), s='sun', st='ready', subs='gen', w=False),
 dict(t='Crónica de un asesino en serie', k='살인의 추억', y=2003, rt='2 h 12 min', c=('#8a7a3a','#1d1a0c'), s='field', st='ready', subs='ready', w=True),
 dict(t='La doncella', k='아가씨', y=2016, rt='2 h 25 min', c=('#3a2a5a','#0f0a1a'), s='moon', st='dl', p=62, subs='wait', w=False),
 dict(t='Encontré al diablo', k='악마를 보았다', y=2010, rt='2 h 24 min', c=('#1f2a3a','#05080c'), s='rain', st='lib', subs='none', w=False),
 dict(t='Estación Zombie', k='부산행', y=2016, rt='1 h 58 min', c=('#5a3a1a','#140c05'), s='rail', st='ready', subs='ready', w=True),
 dict(t='Decision to Leave', k='헤어질 결심', y=2022, rt='2 h 18 min', c=('#1a4a5a','#04121a'), s='wave', st='stall', p=18, subs='wait', w=False),
 dict(t='El extraño', k='곡성', y=2016, rt='2 h 36 min', c=('#3a4a1a','#0b0f04'), s='rain', st='ready', subs='ai', w=False),
 dict(t='Burning', k='버닝', y=2018, rt='2 h 28 min', c=('#8a3a10','#1a0a03'), s='sun', st='norel', subs='none', w=False),
 dict(t='Madre', k='마더', y=2009, rt='2 h 9 min', c=('#4a4a52','#0c0c10'), s='field', st='ready', subs='ready', w=False),
]
def shape(s, c):
    a = 'rgba(255,255,255,.18)'
    return {
     'win': f'<div class="shape" style="left:18%;top:16%;width:64%;height:34%;border:5px solid {a};background:linear-gradient(90deg,transparent 48%,{a} 48% 52%,transparent 52%)"></div>',
     'sun': '<div class="shape" style="left:50%;top:22%;width:46%;aspect-ratio:1;margin-left:-23%;border-radius:50%;background:radial-gradient(circle,#ffcc66,#ff5a1f 60%,transparent 62%)"></div>',
     'field': '<div class="shape" style="left:0;right:0;bottom:30%;height:22%;background:repeating-linear-gradient(170deg,rgba(255,230,150,.25) 0 3px,transparent 3px 9px)"></div>',
     'moon': '<div class="shape" style="right:16%;top:12%;width:30%;aspect-ratio:1;border-radius:50%;background:radial-gradient(circle at 35% 35%,#f4e9ff,#b9a3e6 70%)"></div>',
     'rain': '<div class="shape" style="inset:0;background:repeating-linear-gradient(100deg,transparent 0 10px,rgba(255,255,255,.08) 10px 11px)"></div>',
     'rail': '<div class="shape" style="left:20%;right:20%;bottom:28%;height:40%;background:repeating-linear-gradient(0deg,rgba(255,210,150,.25) 0 3px,transparent 3px 16px);clip-path:polygon(40% 0,60% 0,100% 100%,0 100%)"></div>',
     'wave': '<div class="shape" style="left:-10%;right:-10%;top:40%;height:30%;border-radius:50%;border-top:4px solid rgba(160,230,255,.4)"></div>',
    }[s]
def art(m):
    return f'<div class="art" style="background:radial-gradient(circle at 30% 20%,{m["c"][0]},{m["c"][1]} 75%)">{shape(m["s"], m["c"])}<span class="pt">{E(m["t"])}</span><span class="pk" lang="ko">{m["k"]}</span></div>'

def media_badges(m, show_lib=False):
    b = []
    if show_lib: b.append(f'<span class="badge b-lib">{ic("bookmark",13)} In library</span>')
    st = m['st']
    if st == 'ready': b.append(f'<span class="badge b-ready">{ic("play",13)} Ready</span>')
    elif st == 'dl': b.append(f'<span class="badge b-busy">{ic("download",13)} Downloading</span>')
    elif st == 'stall': b.append(f'<span class="badge b-warn">{ic("warn",13)} Download stalled</span>')
    elif st == 'norel': b.append(f'<span class="badge b-warn">{ic("warn",13)} No release found</span>')
    elif st == 'lib': b.append('<span class="badge b-muted">Not downloaded</span>')
    sb = m['subs']
    if sb == 'ready': b.append(f'<span class="badge b-subs">{ic("cc",13)} Subtitles ready</span>')
    elif sb == 'ai': b.append(f'<span class="badge b-ai">{ic("spark",13)} AI subtitles ready</span>')
    elif sb == 'gen': b.append(f'<span class="badge b-ai">{ic("spark",13)} Generating subtitles</span>')
    elif sb == 'wait': b.append(f'<span class="badge b-muted">{ic("cc",13)} Subtitles queued</span>')
    return '<div class="badges">' + ''.join(b) + '</div>'

def progress(m):
    if m['st'] == 'dl':
        return f'<div class="prog" aria-label="Download progress"><div class="bar" role="progressbar" aria-valuenow="{m["p"]}" aria-valuemin="0" aria-valuemax="100"><i style="width:{m["p"]}%"></i></div><small><span>{m["p"]}% · 1.4 of 2.3 GB</span><span>~6 min left</span></small></div>'
    if m['st'] == 'stall':
        return f'<div class="prog"><div class="bar stalled" role="progressbar" aria-valuenow="{m["p"]}" aria-valuemin="0" aria-valuemax="100"><i style="width:{m["p"]}%"></i></div><small><span>{m["p"]}% · 0 peers</span><span>stalled 12 min</span></small></div>'
    return ''

def toggle(title, on):
    plus, check = ic('plus',18), ic('check',18)
    lab = ('Remove ' + title + ' from library') if on else ('Add ' + title + ' to library')
    return (f'<button class="toggle" type="button" aria-pressed="{str(on).lower()}" aria-label="{E(lab)}" data-title="{E(title)}" '
            f'data-plus=\'{plus}\' data-check=\'{check}\'>{check if on else plus}</button>')

def libcard(m):
    st = m['st']
    if st == 'ready': act = f'<button class="btn btn--primary" type="button">{ic("play",14)} Play</button>'
    elif st in ('dl',): act = f'<button class="btn" type="button">{ic("pause",14)} Pause</button>'
    elif st == 'stall': act = f'<button class="btn" type="button">{ic("reset",14)} Retry</button>'
    elif st == 'norel': act = f'<button class="btn" type="button">{ic("search",14)} Search again</button>'
    else: act = f'<button class="btn" type="button">{ic("download",14)} Download</button>'
    w = f'<span class="watched">{ic("eye",14)} Watched</span>' if m['w'] else ''
    return f'''<article class="mcard"><div class="poster">{art(m)}{w}{toggle(m["t"], True)}</div>
<div class="body"><h3>{E(m["t"])}</h3><div class="meta">{m["y"]} · {m["rt"]}</div>{media_badges(m)}{progress(m)}
<div class="acts">{act}<button class="btn btn--icon btn--ghost" type="button" aria-label="More actions for {E(m["t"])}">{ic("dots",16)}</button></div></div></article>'''

def tiles():
    return f'''<div class="tiles" role="group" aria-label="Filter by state">
<button class="tile t-ready" type="button" aria-pressed="false">{ic("play",30)}<div><span>Ready</span><b>6</b></div></button>
<button class="tile t-busy" type="button" aria-pressed="false">{ic("download",30)}<div><span>Downloading</span><b>2</b></div></button>
<button class="tile t-subs" type="button" aria-pressed="false">{ic("cc",30)}<div><span>Subtitles pending</span><b>3</b></div></button>
<button class="tile t-lib" type="button" aria-pressed="true">{ic("layers",30)}<div><span>In library</span><b>10</b></div></button>
<button class="tile t-watch" type="button" aria-pressed="false">{ic("eye",30)}<div><span>Watched</span><b>3</b></div></button></div>'''

def lib_filters():
    return f'''<form class="filters" style="grid-template-columns:170px 170px minmax(220px,1fr) 210px auto auto" onsubmit="return false">
<div class="field"><label for="g">Genre</label><div class="inp" id="g">All genres ▾</div></div>
<div class="field"><label for="s">Status</label><div class="inp" id="s">All statuses ▾</div></div>
<div class="field"><label for="q">Search</label><div class="inp" id="q">{ic("search",16)}<span class="ph">Title in your library</span></div></div>
<div class="field"><label for="o">Sort by</label><div class="inp" id="o">Date added (newest) ▾</div></div>
<button class="btn btn--primary" type="button">Apply</button><button class="btn" type="button">{ic("reset",14)} Reset</button></form>'''

def library(theme, slug_title):
    cards = ''.join(libcard(m) for m in M)
    body = f'''<main class="page"><div class="head"><div><h1 class="title">Library</h1><p class="sub">Your movies — playable as soon as the media is ready; subtitles never block playback.</p></div></div>
{tiles()}{lib_filters()}
<div class="resbar"><span>10 movies</span><span>Badges: media state and subtitle state are separate pills</span></div>
<section class="grid g5" aria-label="Library movies">{cards}</section></main>'''
    return page(slug_title, theme, body, 'Library')

# ---- browse ---------------------------------------------------------------
B = [
 dict(t='Parásitos', k='기생충', y=2019, c=('#2b4a3a','#0d1a14'), s='win', lib=True, st='ready', subs='ready', w=True),
 dict(t='Crónica de un asesino en serie', k='살인의 추억', y=2003, c=('#8a7a3a','#1d1a0c'), s='field', lib=True, st='ready', subs='ready', w=True),
 dict(t='The Host', k='괴물', y=2006, c=('#2a4a4a','#081414'), s='wave', lib=False),
 dict(t='Snowpiercer', k='설국열차', y=2013, c=('#8aa0b8','#1a2230'), s='rail', lib=False),
 dict(t='Sed de sangre', k='박쥐', y=2009, c=('#5a0a1a','#140306'), s='moon', lib=False),
 dict(t='Sympathy for Mr. Vengeance', k='복수는 나의 것', y=2002, c=('#3a5a7a','#0a1018'), s='rain', lib=True, st='lib', subs='none', w=False),
 dict(t='El bueno, el malo y el raro', k='좋은 놈, 나쁜 놈, 이상한 놈', y=2008, c=('#a0702a','#201405'), s='sun', lib=False),
 dict(t='A Taxi Driver', k='택시운전사', y=2017, c=('#2a6a3a','#08140a'), s='field', lib=False),
 dict(t='Broker', k='브로커', y=2022, c=('#7a5a8a','#140c18'), s='rain', lib=False),
 dict(t='The Attorney', k='변호인', y=2013, c=('#4a4a6a','#0c0c14'), s='win', lib=False),
 dict(t='Secret Sunshine', k='밀양', y=2007, c=('#c0a040','#2a1f05'), s='sun', lib=False),
 dict(t='Joint Security Area', k='공동경비구역 JSA', y=2000, c=('#3a4a2a','#0a0c06'), s='wave', lib=True, st='dl', p=41, subs='wait', w=False),
]
def bcard(m):
    w = f'<span class="watched">{ic("eye",14)} Watched</span>' if m.get('w') else ''
    badges = media_badges(m, show_lib=True) if m['lib'] else ''
    prog = progress(m) if m.get('st') in ('dl',) else ''
    return f'''<article class="mcard"><div class="poster">{art(m)}{w}{toggle(m["t"], m["lib"])}</div>
<div class="body"><h3><a href="#" style="color:inherit;text-decoration:none">{E(m["t"])}</a></h3><div class="meta">{m["y"]}</div>{badges}{prog}</div></article>'''

def browse(theme):
    cards = ''.join(bcard(m) for m in B)
    body = f'''<main class="page"><div class="head"><div><h1 class="title">Browse</h1><p class="sub">The TMDB catalog. Filters, page and scroll survive opening a movie and coming back.</p></div></div>
<form class="filters" style="grid-template-columns:150px 100px 220px 1.4fr 1fr" onsubmit="return false" aria-label="Catalog filters">
<div class="field"><label>Genre</label><div class="inp">Thriller ▾</div></div>
<div class="field"><label>Country</label><div class="inp">KR</div></div>
<div class="field"><span class="lbl" id="yr">Years</span><div class="range" role="group" aria-labelledby="yr"><div class="inp" aria-label="From year">2000</div><span>–</span><div class="inp" aria-label="To year">2024</div></div></div>
<div class="field"><label>Actor / actress</label><div class="inp"><span class="chip">Song Kang-ho ×</span><span class="ph">Add a person…</span></div></div>
<div class="field"><label>Director</label><div class="inp">{ic("search",16)}<span class="ph">Search a director…</span></div></div>
<div class="field" style="grid-column:1 / span 4"><label>Title</label><div class="inp">{ic("search",16)}<span class="ph">Search by title (ignores the other filters)</span></div></div>
<div style="display:flex;gap:10px;justify-content:flex-end"><button class="btn btn--primary" type="button">Apply filters</button><button class="btn" type="button">{ic("reset",14)} Reset</button></div>
</form>
<div class="chips" aria-label="Active filters"><span class="fchip">Thriller <button type="button" aria-label="Remove Thriller">×</button></span><span class="fchip">Korea <button type="button" aria-label="Remove Korea">×</button></span><span class="fchip">2000–2024 <button type="button" aria-label="Remove year range">×</button></span><span class="fchip">With Song Kang-ho <button type="button" aria-label="Remove Song Kang-ho">×</button></span><button class="linkbtn" type="button">Clear all</button></div>
<div class="resbar"><span>38 results · sorted by popularity · page 2 of 4</span><span class="urlnote">/browse?genre=53&amp;country=KR&amp;from=2000&amp;to=2024&amp;cast=17279&amp;page=2</span></div>
<section class="grid g6" aria-label="Results">{cards}</section>
<nav class="pager" aria-label="Pages"><button class="btn" type="button">‹ Prev</button><button class="btn" type="button">1</button><button class="btn" type="button" aria-current="page">2</button><button class="btn" type="button">3</button><button class="btn" type="button">4</button><button class="btn" type="button">Next ›</button></nav>
<p class="note" style="text-align:center;margin-top:10px">The “Korean thrillers” shortcut is gone. <b>+</b> adds to the library without downloading; <b>✓</b> removes (asks what to delete).</p>
</main>'''
    return page('Browse', theme, body, 'Browse')

# ---- detail -----------------------------------------------------------------
CAST = [('Song Kang-ho','Kim Ki-taek','#5a6a3a'),('Lee Sun-kyun','Park Dong-ik','#3a4a6a'),('Cho Yeo-jeong','Choi Yeon-gyo','#6a3a5a'),('Choi Woo-shik','Kim Ki-woo','#3a6a5a'),('Park So-dam','Kim Ki-jung','#7a4a2a'),('Lee Jung-eun','Moon-gwang','#4a3a7a'),('Jang Hye-jin','Chung-sook','#6a5a3a')]
SYN = ('Tanto Gi Taek como su familia están sin trabajo. Cuando su hijo mayor, Gi Woo, empieza a impartir clases particulares en la adinerada casa de los Park, '
       'las dos familias, que tienen mucho en común pese a pertenecer a dos mundos totalmente distintos, entablan una relación de resultados imprevisibles. '
       'Lo que empieza como un plan ingenioso para infiltrarse en la vida de los Park termina revelando una red de mentiras, deseos y resentimientos que ninguno de ellos podrá controlar.')
def detail_body(dialog=''):
    m = M[0]
    cast = ''.join(f'<a class="person" href="#" title="Browse movies with {E(n)}"><span class="avatar" style="background:radial-gradient(circle at 35% 30%,{c},#111 85%)" aria-hidden="true">{"".join(w[0] for w in n.split()[:2])}</span><b>{E(n)}</b><span>{E(r)}</span></a>' for n,r,c in CAST)
    return f'''<main class="page">
<section class="hero"><div class="poster">{art(m)}<span class="watched">{ic("eye",14)} Watched</span></div>
<div><h1 class="dt">Parásitos</h1><p class="orig">Título original: <b lang="ko">기생충</b> <span lang="en">(Parasite)</span></p>
<ul class="facts"><li>2019</li><li>{ic("clock",16)} 2 h 12 min</li><li>★ 8.5</li><li>Korean</li><li>1080p WEB-DL</li></ul>
<div class="genres"><span>Comedia</span><span>Suspense</span><span>Drama</span></div>
<p class="credit">Director: <a href="#">Bong Joon-ho</a></p>
<div class="badges" style="margin-top:14px">{media_badges(dict(st="ready", subs="ready"), show_lib=True)[20:-6]}<span class="badge b-ai">{ic("spark",13)} AI: ES (translated)</span></div>
<div class="syn"><p id="syn" class="clamp">{SYN}</p><button class="linkbtn" type="button" data-more aria-controls="syn" aria-expanded="false">Show more</button></div>
<div class="dacts"><button class="btn btn--primary btn--lg" type="button">{ic("play",18)} Play</button>
<button class="btn btn--lg" type="button" aria-pressed="true">{ic("check",18)} In library</button>
<button class="btn btn--lg" type="button" data-watch aria-pressed="true">{ic("eye",18)}<span> Watched</span></button>
<button class="btn btn--lg btn--ghost" type="button">{ic("search",18)} Look for a better version</button><span class="proposal">decision pending</span></div>
<p class="note" style="margin-top:8px">“Look for a better version” replaces “Download again”: searches releases above the current 1080p WEB-DL and swaps the file, keeping subtitles.</p>
</div></section>
<section class="sec" aria-labelledby="cast-h"><h2 id="cast-h">Main cast</h2><div class="cast">{cast}</div></section>
<p class="crumb">No “‹ Browse” button here: the top menu and the browser Back both return to your filtered page.</p>
</main>{dialog}'''

def detail(theme):
    return page('Movie detail', theme, detail_body(), 'Browse')

def remove_dialog(theme):
    d = f'''<div class="scrim"><div class="dialog" role="dialog" aria-modal="true" aria-labelledby="rm-h" aria-describedby="rm-d">
<h2 id="rm-h">Remove “Parásitos” from your library?</h2>
<p id="rm-d">Choose what to delete from disk. Subtitles generated by AI or transcribed with Whisper took GPU time — keeping them is the default.</p>
<label class="opt"><input id="o-video" type="checkbox" checked><span><b>Video file</b><small>Parasite.2019.1080p.WEB-DL.mkv</small></span><span class="size">2.3 GB</span></label>
<label class="opt"><input id="o-dl" type="checkbox" checked><span><b>Downloaded subtitles</b><small>ES, EN — OpenSubtitles, Subdl (easy to fetch again)</small></span><span class="size">2 files</span></label>
<label class="opt keep"><input id="o-ai" type="checkbox"><span><b>AI / transcribed subtitles</b><small>ES translated · KO transcribed (Whisper, 38 min of GPU)</small></span><span class="size">2 files</span></label>
<div class="summary" id="sum" aria-live="polite"></div>
<div class="dfoot"><button class="btn" type="button">Cancel</button><button class="btn btn--danger" type="button">{ic("trash",16)} Remove from library</button></div>
</div></div>'''
    return page('Remove from library', theme, detail_body(d), 'Library')

def settings(theme):
    def mini(t):
        if t=='classic':
            bg='radial-gradient(160px 90px at 15% 0,rgba(59,111,224,.5),transparent 70%),radial-gradient(140px 80px at 100% 0,rgba(34,211,238,.3),transparent 65%),radial-gradient(120px 80px at 70% 110%,rgba(139,92,246,.4),transparent 70%),#070a17'
            deco='<div style="position:absolute;left:14px;top:12px;font:800 14px Segoe UI;letter-spacing:.28em;color:#5b8cff">CINEMA</div>'
            bar='linear-gradient(90deg,#22d3ee,#3b6fe0 55%,#8b5cf6)'
        else:
            bg='linear-gradient(180deg,#1a1230,#130e22)'
            deco='<div style="position:absolute;left:0;top:0;bottom:0;width:40px;background:repeating-linear-gradient(180deg,transparent 0 40px,#3a2314 40px 44px),repeating-linear-gradient(90deg,#b01c2e 0 6px,#1d3f8a 6px 11px,#e8a92e 11px 15px,#5e2a86 15px 21px)"></div><div style="position:absolute;right:12px;top:8px;padding:2px 8px;border:2px solid #ff3f6c;border-radius:6px;color:#ffe3ea;font:italic 700 13px Impact,sans-serif;text-shadow:0 0 6px #ff3f6c;box-shadow:0 0 8px #ff1f55">VIDEOCLUB</div><div style="position:absolute;left:50px;top:10px;font:400 16px Impact,sans-serif;color:#fff">CINEMA</div>'
            bar='#efe3c8'
        cards=''.join(f'<div style="position:absolute;top:{70}px;left:{50+i*42}px;width:34px;height:50px;border-radius:4px;background:linear-gradient(160deg,{c},#111)"></div>' for i,c in enumerate(['#2b4a3a','#6b1010','#8a7a3a','#3a2a5a']))
        return f'<div class="mini" style="background:{bg}" aria-hidden="true">{deco}{cards}<div style="position:absolute;left:50px;right:30px;top:44px;height:14px;border-radius:4px;background:{bar}"></div></div>'
    opts=[('classic','Classic','Dark indigo look: blue accent with cyan and violet highlights'),('videoclub','Videoclub','80s rental store: neon, VHS shelves, paper filters')]
    tc=''.join(f'<label class="tcard">{mini(v)}<input type="radio" name="theme" value="{v}" {"checked" if v==theme else ""}><span class="tb"><span><b>{l}</b><small>{d}</small></span><span class="radio" aria-hidden="true"></span></span></label>' for v,l,d in opts)
    body=f'''<main class="page"><div class="head"><div><h1 class="title">Settings</h1><p class="sub">Server-wide preferences.</p></div></div>
<div class="set">
<section class="panel" aria-labelledby="ap-h"><h2 id="ap-h">Appearance</h2><p>Theme for every screen. Applies to all devices on this server; the TV picks it up on its next refresh. More themes can be added later — each is a set of colors, fonts and a background.</p>
<fieldset class="themes"><legend>Theme</legend>{tc}</fieldset></section>
<section class="panel" aria-labelledby="dl-h"><h2 id="dl-h">Downloads and subtitles</h2><p>Unchanged — shown for context.</p>
<div class="rows"><div class="field"><label>Quality profile</label><div class="inp">Auto ▾</div></div><div class="field"><label>Subtitle languages</label><div class="inp">es, en</div></div>
<div class="field"><label>Minimum free space (GB)</label><div class="inp">20</div></div><div class="field"><label>Capability tier</label><div class="inp">GPU ▾</div></div></div>
<div style="margin-top:16px"><button class="btn btn--primary" type="button">Save</button></div></section></div></main>'''
    return page('Settings — Appearance', theme, body, 'Settings')

def player(theme):
    body=f'''<main class="player"><div class="frame" aria-hidden="true"></div>
<div class="ptop"><button class="btn" type="button" aria-label="Back to Parásitos">{ic("back",18)} Back</button><div class="ptitle">Parásitos<small>2019 · 2 h 12 min</small></div><div style="margin-left:auto;display:flex;gap:10px"><button class="btn btn--ghost" type="button">{ic("cc",18)} Subtitles</button></div></div>
<div class="callout up" style="left:40px;top:92px">Back returns to /movie/496243 (this movie). The “‹ Library” button is gone — the top menu covers it.</div>
<div class="pbot"><div class="seek" role="slider" aria-label="Seek" aria-valuemin="0" aria-valuemax="7920" aria-valuenow="3010" tabindex="0"><i></i><b></b></div>
<div class="pctl"><button class="btn btn--icon" type="button" aria-label="Pause">{ic("pause",18)}</button><span class="time">50:10 / 2:12:00</span><span class="sp"></span><button class="btn btn--ghost" type="button">{ic("cc",18)} ES</button></div></div></main>'''
    return page('Player', theme, body, '')

def detail_actions(theme):
    def pill(cls, icon, label, extra=''):
        return f'<span class="badge {cls}{(" "+extra) if extra else ""}">{ic(icon,13)} {E(label)}</span>'
    def rel_card(value, quality, pills, indexer, meta, langs, note, name, checked=False, disabled=False):
        attrs = ' checked' if checked else ''
        dis = ' disabled' if disabled else ''
        cls = 'relcard disabled' if disabled else 'relcard'
        tags = ''.join(f'<span class="tag">{E(l)}</span>' for l in langs)
        note_html = f'<span class="relnote">{E(note)}</span>' if note else ''
        return f'''<label class="{cls}"><input type="radio" name="rel08" value="{E(value)}"{attrs}{dis}>
<span class="relmain"><span class="relline"><b class="relq">{E(quality)}</b>{pills}<span class="tag">{E(indexer)}</span><span class="relmeta">{E(meta)}</span></span>
<span class="relline"><span class="reltags">{tags}</span><span class="relname" title="{E(name)}">{E(name)}</span></span>{note_html}</span></label>'''

    statuses = f'''<section class="panel actpanel" aria-labelledby="st-h">
<h2 id="st-h">Statuses <span class="proposal">proposal</span></h2>
<p class="pnote">Replaces green hint: “found” is not “downloaded”; label always shown; tone drives border/fill/icon.</p>
<div class="availrow">{pill('b-muted','search','Indexers · 1 release found','chip-outline')}<span class="stsep">availability is separate from media state</span></div>
<div class="stgroups">
<div class="strow"><span class="stlabel">Playable</span><div class="sttone">{pill('b-ready','play','Ready')}{pill('b-subs','cc','Subtitles ready')}{pill('b-watch','eye','Watched')}</div></div>
<div class="strow"><span class="stlabel">Downloading</span><div class="sttone">{pill('b-busy','download','Downloading')}<div class="actprog"><div class="bar vbar" role="progressbar" aria-valuenow="62" aria-valuemin="0" aria-valuemax="100"><i style="width:62%"></i></div><small><span>62% · 1.4 of 2.3 GB</span><span>~6 min left</span></small></div></div></div>
<div class="strow"><span class="stlabel">Stalled / no release</span><div class="sttone">{pill('b-warn','warn','Download stalled')}{pill('b-warn','warn','No release found')}</div></div>
<div class="strow"><span class="stlabel">Queued</span><div class="sttone">{pill('b-muted','clock','Requested')}{pill('b-muted','cc','Subtitles queued')}</div></div>
<div class="strow"><span class="stlabel">Failed</span><div class="sttone">{pill('b-err','x','Failed')}{pill('b-err','x','Subtitles failed')}</div></div>
</div></section>'''

    rels = f'''<section class="panel actpanel" aria-labelledby="rel-h">
<h2 id="rel-h">Release buttons <span class="proposal">proposal</span></h2>
<p class="pnote">One pill family and selectable release cards replace the loose hint + pill mix.</p>
<div class="relcards" role="radiogroup" aria-label="Releases">
{rel_card('a','1080p BluRay REMUX H.264','','TorrentGalaxy','8.4 GB · 12 seeders',['ES','EN'],'','Parasite.2019.1080p.BluRay.REMUX.H.264-FGT.mkv',checked=True)}
{rel_card('b','1080p WEB-DL H.264',pill('b-ready','check','Recommended'),'YTS','2.3 GB · 48 seeders',['ES','EN'],'','Parasite.2019.1080p.WEB-DL.H.264-YIFY.mkv')}
{rel_card('c','720p WEB-DL H.264','','The Pirate Bay','1.4 GB · 22 seeders',['EN','KO'],'Lower resolution than your current file','Parasite.2019.720p.WEB-DL.H.264-PiA.mkv')}
{rel_card('cur','1080p WEB-DL H.265',pill('b-muted','dots','Current'),'YTS','2.8 GB · 36 seeders',['EN'],'','Parasite.2019.1080p.WEB-DL.H.265-YIFY.mkv',disabled=True)}
</div>
<div class="relfoot"><span class="relsum">The normal Download would take 1080p WEB-DL H.264.</span><span class="btns"><button class="btn btn--ghost" type="button">Cancel</button><button class="btn btn--primary" type="button">{ic('download',15)} Replace with this release</button></span></div></section>'''

    list_items = ''.join(
        f'<li><button class="ddopt{(" active") if active else ""}" type="button" role="menuitemcheckbox" aria-checked="{"true" if active else "false"}"><span class="ck{("" if active else " empty")}" aria-hidden="true">{ic("check",17)}</span><span>{E(label)}</span></button></li>'
        for label, active in [('Korean thrillers (2)', True), ('Cult classics (1)', False), ('Watch later (0)', False)])
    option_items = ''
    for label, checkbox in [('Watched', True), ('Look for a better version', False), ('Choose a release…', False), ('Search subtitles again', False)]:
        role = 'menuitemcheckbox' if checkbox else 'menuitem'
        aria = ' aria-checked="false"' if checkbox else ''
        option_items += f'<li><button class="ddopt" type="button" role="{role}"{aria}><span class="ck empty" aria-hidden="true">{ic("check",17)}</span><span>{E(label)}</span></button></li>'

    menus = f'''<section class="panel actpanel" aria-labelledby="mn-h">
<div class="mhead"><div><h2 id="mn-h">Menus <span class="proposal">proposal</span></h2>
<p class="pnote">Dropdown triggers share the detail-action shape; the chevron rotates open and panels use theme tokens.</p></div>
<div class="act-row" aria-label="Other detail actions"><button class="btn btn--primary" type="button">{ic('play',14)} Play</button><button class="btn" type="button" aria-pressed="true">{ic('check',14)} In library</button><button class="btn btn--ghost" type="button">{ic('play',14)} Trailer</button><button class="btn btn--ghost" type="button">{ic('back',14)} Back</button></div></div>
<div class="mcols">
<div class="ddwrap"><button class="btn btn--ghost ddbtn open" type="button" aria-expanded="true" aria-haspopup="menu">In 2 lists <span class="chev">{ic('chevron',15)}</span></button>
<ul class="ddpanel" role="menu" aria-label="Lists">{list_items}</ul>
<p class="ddhint">Creates lists in Settings</p></div>
<div class="ddwrap"><button class="btn btn--ghost ddbtn open" type="button" aria-expanded="true" aria-haspopup="menu">+ Options <span class="chev">{ic('chevron',15)}</span></button>
<ul class="ddpanel" role="menu" aria-label="Options">{option_items}</ul></div>
</div></section>'''

    body = f'''<main class="page act08"><div class="head"><div><h1 class="title">Detail — statuses, release buttons and dropdowns</h1><p class="sub">Proposal for S4, shown in the active theme: statuses, release buttons and dropdowns in one family.</p></div></div>
<div class="actgrid">{statuses}{rels}</div>
{menus}</main>'''
    return page('Detail — statuses, release buttons and dropdowns (proposal)', theme, body, 'Browse')

files = [
 ('01-library-classic.html','Library — Classic', library('classic','Library — Classic'), 'New default palette: blue accent with cyan and violet highlights; poster cards, separate badges and progress bar'),
 ('02-library-videoclub.html','Library — Videoclub', library('videoclub','Library — Videoclub'), 'Playful neon and paper filter panel; narrower content column because of the shelves'),
 ('03-browse.html','Browse — filters and + toggle', browse('videoclub'), 'Year range, actor and director filters with removable chips; page lives in the URL'),
 ('04-detail.html','Movie detail', detail('classic'), 'Original title, runtime, director, collapsible synopsis, main cast; no Browse button'),
 ('05-remove-dialog.html','Remove from library dialog', remove_dialog('classic'), 'Explicit per-kind deletion; AI subtitles kept by default (one more decision for the user)'),
 ('06-settings-appearance.html','Settings — Appearance', settings('classic'), 'Theme picker with live previews; server-wide (one setting for every device)'),
 ('07-player.html','Player — back to movie', player('classic'), 'Back goes to the movie; Library button removed'),
 ('08-detail-actions.html','Detail — statuses, release buttons and dropdowns (proposal)', detail_actions('classic'), 'Replaces the loose hint + pill mix with one pill family and card-style release rows; previews Classic and Videoclub'),
]
for f,_,h,_ in files:
    open(os.path.join(OUT,f),'w',encoding='utf-8').write(h)
manifest = {"title":"Cinema themes and UX round 2","brief":"Selectable themes (Classic, Videoclub) in Settings, plus Library/Browse/Detail/Player UX changes and the Detail actions proposal (S4), to validate before implementation","feature":"odd/tasks/design-consistency.md",
 "artboards":[{"file":f,"title":t,"tradeoff":tr,"width":1440,"height":900} for f,t,_,tr in files]}
json.dump(manifest, open(os.path.join(OUT,'design.json'),'w',encoding='utf-8'), indent=2, ensure_ascii=False)
print("ok", [f for f,*_ in files])
