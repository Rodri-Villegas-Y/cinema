import random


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
