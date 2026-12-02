import math, random

def _bez(p0,p1,p2,p3,t):
    u=1-t
    return (u**3*p0[0]+3*u*u*t*p1[0]+3*u*t*t*p2[0]+t**3*p3[0], u**3*p0[1]+3*u*u*t*p1[1]+3*u*t*t*p2[1]+t**3*p3[1])

def _spine(p0,p1,p2,p3,n,w0,w1,h):
    out=[]
    pts=[_bez(p0,p1,p2,p3,i/(n-1)) for i in range(n)]
    for i,(x,y) in enumerate(pts):
        a=pts[min(i+1,n-1)]; b=pts[max(i-1,0)]
        ang=math.degrees(math.atan2(a[1]-b[1],a[0]-b[0]))
        w=w0+(w1-w0)*i/(n-1)
        out.append(f'<g transform="translate({x:.1f},{y:.1f}) rotate({ang+90:.1f})"><ellipse rx="{w:.1f}" ry="{h:.1f}" fill="url(#bone)"/><ellipse rx="{w*0.82:.1f}" ry="{h*0.35:.1f}" cy="{-h*0.35:.1f}" fill="rgba(255,255,255,.10)"/><ellipse rx="{w*0.25:.1f}" ry="{h*0.6:.1f}" fill="#05090a" opacity=".7"/></g>')
    return ''.join(out)

def biomech_svg():
    r=random.Random(7)
    tube=lambda d,w: f'<path d="{d}" fill="none" stroke="#030505" stroke-width="{w+8}"/><path d="{d}" fill="none" stroke="url(#metal)" stroke-width="{w}"/><path d="{d}" fill="none" stroke="rgba(190,220,215,.22)" stroke-width="{max(2,w*0.12):.0f}" stroke-dasharray="2 {w*0.35:.0f}"/>'
    arches=''.join(f'<ellipse cx="720" cy="{150+i*6}" rx="{70+i*46}" ry="{120+i*40}" fill="none" stroke="rgba(130,170,165,{0.20-i*0.012:.3f})" stroke-width="{3+i*1.4:.1f}"/>' for i in range(14))
    ribsL=_spine((40,-40),(170,250),(-40,520),(110,960),26,58,30,15)
    ribsR=_spine((1400,-40),(1270,250),(1480,520),(1330,960),26,58,30,15)
    ribsTop=_spine((180,20),(520,120),(920,120),(1260,20),30,22,22,9)
    tubes=tube("M -20 300 C 120 360, 60 520, 190 640 S 120 880, 210 940",46)+tube("M 1460 260 C 1320 330, 1400 520, 1250 640 S 1320 860, 1230 940",46)+tube("M 0 120 C 200 60, 300 200, 420 90",26)+tube("M 1440 120 C 1240 60, 1140 200, 1020 90",26)
    cables=''.join(f'<path d="M {x} 0 C {x+r.randint(-40,40)} 200, {x+r.randint(-80,80)} 500, {x+r.randint(-30,30)} 900" fill="none" stroke="rgba(40,55,57,.9)" stroke-width="{r.randint(3,8)}"/>' for x in [70,95,120,1320,1345,1372])
    lights=''.join(f'<ellipse cx="{x}" cy="{y}" rx="9" ry="5" fill="#ffae3a" opacity=".85" filter="url(#bl)"/>' for x,y in [(42,360),(46,384),(50,408),(54,432),(58,456)])
    return f'''<svg class="art-bg" viewBox="0 0 1440 900" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">
<defs>
<radialGradient id="tun" cx="50%" cy="18%" r="45%"><stop offset="0" stop-color="#7ff5e6" stop-opacity=".55"/><stop offset=".35" stop-color="#1f6f69" stop-opacity=".35"/><stop offset="1" stop-color="#040708" stop-opacity="0"/></radialGradient>
<radialGradient id="vig" cx="50%" cy="50%" r="75%"><stop offset=".55" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".85"/></radialGradient>
<radialGradient id="bone" cx="40%" cy="35%" r="70%"><stop offset="0" stop-color="#7d8f8c"/><stop offset=".45" stop-color="#2e3b3c"/><stop offset="1" stop-color="#070b0c"/></radialGradient>
<linearGradient id="metal" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0a1012"/><stop offset=".45" stop-color="#4a5d5f"/><stop offset=".55" stop-color="#7d908d"/><stop offset="1" stop-color="#0a1012"/></linearGradient>
<radialGradient id="pod" cx="50%" cy="55%" r="55%"><stop offset="0" stop-color="#ffcf7a"/><stop offset=".3" stop-color="#e2701c"/><stop offset=".7" stop-color="#3a1606"/><stop offset="1" stop-color="#0b0503"/></radialGradient>
<filter id="bl" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="4"/></filter>
<filter id="grain"><feTurbulence type="fractalNoise" baseFrequency=".9" numOctaves="2" seed="3"/><feColorMatrix values="0 0 0 0 .5  0 0 0 0 .6  0 0 0 0 .6  0 0 0 .06 0"/></filter>
</defs>
<rect width="1440" height="900" fill="#040708"/>
<rect width="1440" height="900" fill="url(#tun)"/>
{arches}
<path d="M 700 250 L 704 210 L 712 206 L 716 250 Z" fill="#071012" opacity=".9"/><circle cx="708" cy="200" r="5" fill="#071012"/>
{cables}{tubes}{ribsTop}{ribsL}{ribsR}
<g transform="translate(1376 430)"><rect x="-38" y="-110" width="76" height="220" rx="38" fill="#141c1e" stroke="#3b4a4c" stroke-width="5"/><rect x="-30" y="-100" width="60" height="200" rx="30" fill="url(#pod)"/><ellipse cx="0" cy="10" rx="40" ry="90" fill="#ff9a3c" opacity=".35" filter="url(#bl)"/><path d="M -6 -20 c 18 -6 22 26 4 34 c -14 6 -20 -8 -10 -14" fill="none" stroke="#5a2408" stroke-width="5" opacity=".8"/></g>
{lights}
<rect width="1440" height="900" filter="url(#grain)"/>
<rect width="1440" height="900" fill="url(#vig)"/>
</svg>'''

def videoclub_svg():
    r=random.Random(11)
    pal=['#b01c2e','#1d3f8a','#e8a92e','#1b1b1b','#5e2a86','#2c7a5a','#d9d2bd','#18295c','#c4512a','#0f5f6e','#7a1b4a','#202020']
    def shelf(x0,x1,y0,rows,rowh=118):
        out=[]
        for k in range(rows):
            y=y0+k*rowh; x=x0
            out.append(f'<rect x="{x0-8}" y="{y-rowh+10}" width="{x1-x0+16}" height="{rowh-4}" fill="#1a0f0a" opacity=".55"/>')
            while x<x1-14:
                w=r.choice([14,16,18,20,22]); h=r.randint(86,100); c=r.choice(pal)
                lean=0 if r.random()>.08 else r.choice([-6,6])
                lab=r.choice(['#f3ecd8','#fff2b0','#ffffff','#e9e1ff'])
                out.append(f'<g transform="translate({x} {y-h}) rotate({lean} {w/2} {h})"><rect width="{w}" height="{h}" fill="{c}"/><rect x="2" y="{h*0.18:.0f}" width="{w-4}" height="{h*0.5:.0f}" fill="{lab}" opacity=".9"/><rect x="{w/2-1:.0f}" y="{h*0.24:.0f}" width="2" height="{h*0.38:.0f}" fill="#333" opacity=".6"/><rect width="{w}" height="{h}" fill="none" stroke="#000" stroke-opacity=".5"/></g>')
                x+=w+r.choice([0,0,1,2])
            out.append(f'<rect x="{x0-10}" y="{y}" width="{x1-x0+20}" height="14" fill="#6b3f22"/><rect x="{x0-10}" y="{y}" width="{x1-x0+20}" height="3" fill="#9a6538"/><rect x="{x0-10}" y="{y+14}" width="{x1-x0+20}" height="6" fill="#000" opacity=".5"/>')
        return ''.join(out)
    return f'''<svg class="art-bg" viewBox="0 0 1440 900" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false">
<defs>
<linearGradient id="wall" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2a1b45"/><stop offset=".5" stop-color="#1a1230"/><stop offset="1" stop-color="#0e0a1c"/></linearGradient>
<radialGradient id="cone" cx="50%" cy="0%" r="100%"><stop offset="0" stop-color="#ffe2a0" stop-opacity=".55"/><stop offset="1" stop-color="#ffe2a0" stop-opacity="0"/></radialGradient>
<radialGradient id="vig2" cx="50%" cy="45%" r="75%"><stop offset=".5" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity=".75"/></radialGradient>
<filter id="static"><feTurbulence type="fractalNoise" baseFrequency="1.6" numOctaves="1" seed="5"/><feColorMatrix values="0 0 0 0 .55  0 0 0 0 .7  0 0 0 0 1  0 0 0 1 0"/></filter>
<filter id="neon" x="-30%" y="-60%" width="160%" height="220%"><feGaussianBlur stdDeviation="5" result="b"/><feMerge><feMergeNode in="b"/><feMergeNode in="b"/><feMergeNode in="SourceGraphic"/></feMerge></filter>
<filter id="grain2"><feTurbulence type="fractalNoise" baseFrequency=".8" numOctaves="2" seed="9"/><feColorMatrix values="0 0 0 0 .9  0 0 0 0 .8  0 0 0 0 .7  0 0 0 .07 0"/></filter>
<pattern id="brick" width="60" height="30" patternUnits="userSpaceOnUse"><rect width="60" height="30" fill="none"/><path d="M0 29.5H60M30 0V15M0 15H60M0 15V30M60 15V30" stroke="#000" stroke-opacity=".18"/></pattern>
</defs>
<rect width="1440" height="900" fill="url(#wall)"/>
<rect width="1440" height="900" fill="url(#brick)"/>
{shelf(-10,150,180,7)}
{shelf(1290,1450,180,7)}
{shelf(560,1160,118,1,100)}
<g transform="translate(960 0)"><path d="M0 0 V36" stroke="#111" stroke-width="3"/><path d="M-38 70 L-16 36 H16 L38 70 Z" fill="#2b2b2b" stroke="#000"/><ellipse cx="0" cy="70" rx="38" ry="6" fill="#ffe7a8"/><path d="M-38 72 L-260 420 H260 L38 72 Z" fill="url(#cone)"/></g>
<g transform="translate(1180 28) rotate(1.5)"><rect width="120" height="96" rx="10" fill="#3a2a1e" stroke="#120c08" stroke-width="4"/><rect x="10" y="10" width="82" height="66" rx="10" fill="#0b1a2c"/><rect x="10" y="10" width="82" height="66" rx="10" filter="url(#static)" opacity=".75"/><circle cx="106" cy="28" r="5" fill="#c9b48a"/><circle cx="106" cy="46" r="5" fill="#c9b48a"/><rect x="98" y="62" width="14" height="20" fill="#120c08" opacity=".6"/></g>
<g transform="translate(24 96) rotate(-6)"><rect width="128" height="104" rx="4" fill="#d8c7a0" stroke="#5a3d20" stroke-width="3"/><text x="64" y="46" text-anchor="middle" font-family="Impact,'Arial Narrow Bold',sans-serif" font-size="38" fill="#b01c2e">VHS</text><text x="64" y="86" text-anchor="middle" font-family="Impact,'Arial Narrow Bold',sans-serif" font-size="30" fill="#b01c2e">RENTALS</text></g>
<g transform="translate(1318 520) rotate(8)"><rect width="104" height="92" fill="#f6e7b0"/><rect width="104" height="10" fill="#e3cf86"/><text x="52" y="44" text-anchor="middle" font-family="'Segoe Script','Brush Script MT',cursive" font-size="20" fill="#2a2018">New</text><text x="52" y="72" text-anchor="middle" font-family="'Segoe Script','Brush Script MT',cursive" font-size="20" fill="#2a2018">Arrivals</text></g>
<g filter="url(#neon)"><rect x="1000" y="140" width="250" height="62" rx="14" fill="none" stroke="#ff2f66" stroke-width="4" transform="rotate(-2 1125 171)"/><text x="1125" y="186" text-anchor="middle" transform="rotate(-2 1125 171)" font-family="Impact,'Arial Narrow Bold',sans-serif" font-style="italic" font-size="40" letter-spacing="2" fill="#ffd6e2">VIDEOCLUB</text></g>
<rect y="860" width="1440" height="40" fill="#0a0612"/>
<rect width="1440" height="900" filter="url(#grain2)"/>
<rect width="1440" height="900" fill="url(#vig2)"/>
</svg>'''
