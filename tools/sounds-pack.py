"""MusiMix — fabrique les packs de sons (assets/sounds/<nom>.json + .ogg) à partir de banques libres.

    python3 tools/sounds-pack.py <dossier des banques clonées> [noms : drs muldjord guitar bass abass rhodes steel nylon dist strings pizz tremolo violin cello trumpet trombone horn tuba brass]

Banques (GitHub, github.com/sfzinstruments) : DrumGizmo.DRSKit et DrumGizmo.MuldjordKit (CC BY 4.0),
karoryfer.black-and-green-guitars, karoryfer.growlybass, karoryfer.meatbass (CC0), jlearman.jRhodes3d (CC BY),
electric-guitar-FSBS-dist1 (FreePats, CC0), karoryfer-bigcat.cello (CC0), sgossner/VSCO-2-CE (CC0) ; et facebookincubator/Meta-open-sound (CC0),
dont les ZIP « wav » des guitares steel et nylon se décompressent dans <dossier>/meta/steel et <dossier>/meta/nylon.
Batteries : micros mixés en stéréo avec des niveaux fixes (l'équilibre du kit est celui de l'enregistrement).
Attention : le dépôt black-and-green-guitars convertit les fins de ligne et abîme les WAV ; avant de l'extraire,
écrire « *.wav -text » dans son .git/info/attributes.
Instruments : hauteur réelle de chaque note mesurée (justesse corrigée), niveau calé sur l'ancienne banque.
"""
import glob, json, os, re, subprocess, sys, tempfile
import numpy as np, soundfile as sf
from scipy.signal import butter, sosfilt, resample_poly

LIB = sys.argv[1]; WANT = sys.argv[2:] or 'drs muldjord guitar bass abass rhodes steel nylon dist strings pizz tremolo violin cello trumpet trombone horn tuba brass'.split()
OUT = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'assets', 'sounds')
SR = 48000
db = lambda x: 20 * np.log10(np.abs(x).max() + 1e-9)

def read(p):
    x, sr = sf.read(p, dtype='float64')
    if x.ndim > 1: x = x.mean(1)
    return resample_poly(x, 160, 147) if sr == 44100 else x

def trim(x, pre=0.002, floor=-58, maxs=6.0, fade=0.25):
    """Coupe le blanc du début (l'attaque part tout de suite) et la fin inaudible."""
    m = np.abs(x) if x.ndim == 1 else np.abs(x).max(1)
    pk = m.max(); on = int(np.argmax(m > pk * 0.03)); a = max(0, on - int(pre * SR))
    hop = 480; env = np.array([m[i:i + hop].max() for i in range(0, len(m), hop)])
    last = np.nonzero(env > pk * 10 ** (floor / 20))[0]
    z = min(len(m), (last[-1] + 2) * hop if len(last) else len(m), a + int(maxs * SR))
    y = x[a:z].copy(); f = min(int(fade * SR), len(y) // 3)
    w = np.ones(len(y)); w[-f:] = np.cos(np.linspace(0, np.pi / 2, f)) ** 2; w[:24] *= np.linspace(0, 1, 24)
    return y * (w if y.ndim == 1 else w[:, None])

def unopus(o):
    r = subprocess.run(['ffmpeg', '-v', 'error', '-i', '-', '-f', 'f32le', '-ac', '2', '-ar', str(SR), '-'], input=o, capture_output=True, check=True).stdout
    return np.frombuffer(r, 'f4').reshape(-1, 2).astype(float)

def seam(o, lp):
    """La compression abîme un peu le raccord de la boucle : on le décale (0 à 50 ms) là où les deux bouts se rejoignent sans clic."""
    x = unopus(o); s, e = (round(q * SR) for q in lp); n = min(int(.05 * SR), len(x) - e - 3)
    d = np.arange(0, n); D = x[e - 2:e + n + 2] - x[s - 2:s + n + 2]    # écart entre ce qui suit la fin et ce qui suit le début
    err = sum((D[d + k] ** 2).sum(1) for k in range(4)); k = int(np.argmin(err))
    return [round((s + k) / SR, 6), round((e + k) / SR, 6)]

def opus(x, kbps):
    with tempfile.TemporaryDirectory() as d:
        sf.write(d + '/a.wav', x, SR, subtype='FLOAT')
        subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', d + '/a.wav', '-c:a', 'libopus', '-b:a', f'{kbps}k', '-vbr', 'on', d + '/a.ogg'], check=True)
        return open(d + '/a.ogg', 'rb').read()

# Toujours un NOUVEAU nom de fichier pour un nouveau son : l'appli garde les sons en cache sans les relire.
FILES = {'steel': 'guitar-steel', 'nylon': 'guitar-nylon', 'distguitar': 'guitar-dist', 'strings': 'strings-orch', 'tremolo': 'strings-trem', 'pizz': 'strings-pizz', 'violin': 'violin-solo',
         'cello': 'cello-solo', 'trumpet': 'brass-trumpet', 'trombone': 'brass-trombone', 'horn': 'brass-horn', 'tuba': 'brass-tuba', 'brass': 'brass-section'}

def write(name, zones, meta, kbps):
    name = FILES.get(name.removesuffix('-2'), name.removesuffix('-2')) + ('-2' if name.endswith('-2') else '')
    blob = b''; out = []
    for z in zones:
        o = opus(z.pop('x'), kbps)
        if z.get('loop'): z['loop'] = seam(o, z['loop'])
        out.append({**z, 'o': len(blob), 'l': len(o)}); blob += o
    open(f'{OUT}/{name}.ogg', 'wb').write(blob)
    json.dump({'zones': out, **meta}, open(f'{OUT}/{name}.json', 'w'), separators=(',', ':'))
    print(f'{name}: {len(out)} sons, {len(blob) // 1024} Ko')

# ───────────────────────────────────────────── batteries ──

def drums(lib, base, outs, arts, faders, pan):
    """arts : { nom : (dossiers, micros proches, nb de nuances, durée max) } ; faders : gain de chaque micro."""
    B = f'{LIB}/{lib}/{base}/Samples/'; hits = {}
    for art, (dirs, close, n, maxs) in arts.items():
        L = []
        for d in dirs.split('+'):
            for k in sorted({int(f.split('-')[0]) for f in os.listdir(B + d)}):
                mics = {}
                for m in ['OHL', 'OHR', 'AmbL', 'AmbR', *close]:
                    mics[m] = read(f'{B}{d}/{k}-{d}-{m}.flac')
                N = min(len(v) for v in mics.values()); y = np.zeros((N, 2))
                lo = butter(2, 250, 'low', fs=SR, output='sos')
                oh = sosfilt(lo, mics['OHL'][:N] + mics['OHR'][:N])[:9600]
                for m, v in mics.items():
                    v = v[:N]
                    if m in close: # micro en opposition de phase avec les overheads : on l'inverse (sinon les graves se vident)
                        c = sosfilt(lo, v)[:9600]
                        full = np.correlate(oh, c, 'full'); mid = len(c) - 1; cc = full[max(0, mid - 300):mid + 300]
                        if m == 'Snare_bottom' or m == 'Kdrum_front':
                            ref = sosfilt(lo, mics[close[0]][:N])[:9600]
                            if np.dot(ref, c) < 0: v = -v
                        elif abs(cc.min()) > cc.max() * 1.15 and m == close[0]: y = -y  # on garde le micro principal, on inverse le reste
                    p = pan.get(m, 0); g = faders[m]
                    y[:, 0] += v * g * np.cos((p + 1) * np.pi / 4); y[:, 1] += v * g * np.sin((p + 1) * np.pi / 4)
                y = sosfilt(butter(2, 28, 'high', fs=SR, output='sos'), y, axis=0)
                y = trim(y, maxs=maxs) if N > 2400 and db(y) > -60 else y[:0]
                if len(y) > 2400: L.append(y)  # prises vides ou coupées : écartées
        # force réelle de la frappe = niveau des 60 premières ms
        L.sort(key=lambda y: np.sqrt((y[:2880] ** 2).mean()))
        L = [y for y in L if db(y) > db(L[-1]) - 34]
        idx = np.unique(np.round(np.linspace(0, len(L) - 1, min(n, len(L)))).astype(int))
        hits[art] = [L[i] for i in idx]
    # niveaux : la frappe la plus forte de chaque élément garde sa place dans le kit
    top = {a: np.sqrt((h[-1][:4800] ** 2).mean()) for a, h in hits.items()}
    ref = top['snare']
    for a, h in hits.items(): print(f'   {a:9s} {len(h)} nuances, fort : {20 * np.log10(top[a] / ref):+.1f} dB / caisse claire, durée {len(h[-1]) / SR:.1f} s')
    return hits, top

def pack_drums(name, hits, top, bal, dmap, kbps=128):
    """Deux fichiers : 3 nuances de tout d'abord (jouable vite), le reste ensuite."""
    first, rest = [], []
    for a, h in hits.items():
        n = len(h); keep = {round((n - 1) * f) for f in (0.35, 0.7, 1.0)}
        for i, y in enumerate(h):
            y = y * (0.89 / np.abs(y).max())
            rms = np.sqrt((y[:4800] ** 2).mean())
            z = {'name': a, 'pw': round((i + 1) / n, 3), 'g': round(float(bal.get(a, 1) * top[a] / top['snare'] / rms), 4), 'x': y}
            (first if i in keep else rest).append(z)
    print('   crête à pleine force :', {a: round(.2 * .89 * max(z['g'] for z in first + rest if z['name'] == a), 2) for a in hits})
    # g : gain qui redonne à chaque son le niveau de la frappe forte de son élément ; la vélocité fait le reste
    write(name, first, {'drums': dmap, 'gain': 0.2}, kbps)
    write(name + '-2', rest, {}, kbps)

GM = {35: 'kick', 36: 'kick', 38: 'snare', 40: 'snare', 37: 'rim', 39: 'snare', 42: 'hh', 44: 'hhfoot', 46: 'hhopen', 22: 'hh', 26: 'hhopen',
      50: 'tom1', 48: 'tom1', 47: 'tom2', 45: 'tom2', 43: 'tom3', 41: 'tom3', 58: 'tom3', 49: 'crash1', 55: 'crash1', 57: 'crash2', 52: 'crash2', 51: 'ride', 59: 'ride', 53: 'bell', 56: 'bell', 54: 'hh', 80: 'bell', 81: 'bell'}

if 'drs' in WANT:
    fad = {'OHL': 1, 'OHR': 1, 'AmbL': .45, 'AmbR': .45, 'Kdrum_front': 1.0, 'Kdrum_back': .8, 'Snare_top': .9, 'Snare_bottom': .4, 'Hihat': .5, 'Ride': .6, 'Tom1': .9, 'Tom2': .9, 'Tom3': .9}
    pan = {'OHL': -.8, 'OHR': .8, 'AmbL': -1, 'AmbR': 1, 'Hihat': -.45, 'Ride': .4, 'Tom1': -.2, 'Tom2': .25, 'Tom3': .5}
    h, t = drums('DrumGizmo.DRSKit', 'DrumGizmo/DRSKit', None, {
        'kick': ('Kdrum_without_contact', ['Kdrum_back', 'Kdrum_front'], 8, 1.2), 'snare': ('Snare', ['Snare_top', 'Snare_bottom'], 14, 1.0), 'rim': ('Snare_rim', ['Snare_top'], 5, .5),
        'hh': ('Hihat_closed_shank', ['Hihat'], 9, .6), 'hhopen': ('Hihat_open', ['Hihat'], 7, 3.0), 'hhfoot': ('Hihat_foot', ['Hihat'], 4, .4),
        'tom1': ('Tom1', ['Tom1'], 7, 2.0), 'tom2': ('Tom2', ['Tom2'], 7, 2.4), 'tom3': ('Tom3', ['Tom3'], 7, 2.8),
        'crash1': ('Crash_left_shank', [], 5, 4.5), 'crash2': ('Crash_right_shank', [], 5, 4.0), 'ride': ('Ride_tip', ['Ride'], 7, 3.5), 'bell': ('Ride_shank_bell', ['Ride'], 4, 3.5)}, fad, pan)
    BAL = {'rim': 2.8, 'hhfoot': 2.5, 'ride': 1.7, 'tom2': .65, 'tom3': .75, 'crash1': 1.35, 'crash2': 1.6, 'bell': 1.2}
    pack_drums('kit-studio', h, t, BAL, GM)

if 'muldjord' in WANT:
    fad = {'OHL': 1, 'OHR': 1, 'AmbL': .5, 'AmbR': .5, 'KdrumR': .9, 'Trigger': 0, 'Snare_top': .8, 'Snare_bottom': .4, 'Hihat': .6, 'RideR': .7, 'Tom1': .9, 'Tom2': .9, 'Tom3': .9, 'Tom4': .9}
    pan = {'OHL': -.8, 'OHR': .8, 'AmbL': -1, 'AmbR': 1, 'Hihat': -.45, 'RideR': .4, 'Tom1': -.3, 'Tom2': 0, 'Tom3': .25, 'Tom4': .5}
    h, t = drums('DrumGizmo.MuldjordKit', 'DrumGizmo/MuldjordKit', None, {
        'kick': ('KdrumR', ['KdrumR'], 8, 1.0), 'snare': ('Snare', ['Snare_top', 'Snare_bottom'], 14, 1.2),
        'hh': ('HihatClosed', ['Hihat'], 9, .6), 'hhopen': ('HihatOpen', ['Hihat'], 7, 1.5),
        'tom1': ('Tom1', ['Tom1'], 6, 2.0), 'tom2': ('Tom2', ['Tom2'], 6, 2.2), 'tom3': ('Tom4', ['Tom4'], 6, 2.5),
        'crash1': ('CrashL', [], 5, 4.5), 'crash2': ('CrashR', [], 5, 4.0), 'ride': ('RideR', ['RideR'], 6, 3.5), 'bell': ('RideRBell', ['RideR'], 4, 3.5)}, fad, pan)
    pack_drums('kit-rock', h, t, {'ride': 1.8, 'hh': 1.5, 'hhopen': 1.2, 'crash1': .7}, {**GM, 37: 'snare', 44: 'hh'})

# ───────────────────────────────────────────── instruments ──

PC = {'c': 0, 'db': 1, 'd': 2, 'eb': 3, 'e': 4, 'f': 5, 'gb': 6, 'g': 7, 'ab': 8, 'a': 9, 'bb': 10, 'b': 11}

def f0(x, guess):
    """Hauteur réelle (note MIDI, décimale) autour de guess : autocorrélation sur 0,25–1,25 s."""
    y = x[int(.25 * SR):int(1.25 * SR)] * np.hanning(SR)[:max(0, min(SR, len(x) - int(.25 * SR)))] if len(x) >= 1.25 * SR else x[int(.1 * SR):]
    y = y - y.mean(); n = 1 << 18
    ac = np.fft.irfft(np.abs(np.fft.rfft(y, n)) ** 2)[:SR // 15]
    T = SR / (440 * 2 ** ((guess - 69) / 12)); a, b = max(2, int(T * .95)), int(T * 1.05) + 2
    k = a + int(np.argmax(ac[a:b])); p, q_, r = ac[k - 1], ac[k], ac[k + 1]
    # affiné sur plusieurs périodes : quelques centièmes de demi-ton
    m = max(1, min(8, int((len(ac) - 4) / (k + 1)))); c = (k + .5 * (p - r) / (p - 2 * q_ + r + 1e-12)) * m; w = max(2, int(.02 * c / m) + 1)
    if not np.isfinite(c) or int(round(c)) - w < 1 or int(round(c)) + w + 2 >= len(ac): return q_ / (ac[0] + 1e-12), float('nan')
    k2 = int(round(c)) - w + int(np.argmax(ac[int(round(c)) - w:int(round(c)) + w + 1])); p, q2, r = ac[k2 - 1], ac[k2], ac[k2 + 1]
    T2 = (k2 + .5 * (p - r) / (p - 2 * q2 + r + 1e-12)) / m
    return q_ / (ac[0] + 1e-12), 69 + 12 * np.log2(SR / T2 / 440)

# niveau visé (RMS des 400 premières ms à vélocité 0,8), calé sur le reste de la banque MusiMix
TARGET = {'eguitar': 0.0662, 'ebass': 0.0768, 'abass': 0.0643, 'epiano': 0.1085, 'steel': .072, 'nylon': .072, 'distguitar': .1361,
          'violin': .062, 'cello': .078, 'strings': .085, 'pizz': .075, 'trumpet': .066, 'trombone': .082, 'horn': .075, 'tuba': .075, 'brass': .075}

def fpeak(x, guess):
    """Hauteur d'une corde pincée : médiane des partiels 1 à 6 (la caisse de la guitare peut tirer l'un d'eux de 20 centièmes)."""
    y = x[int(.2 * SR):int(1.6 * SR)]; S = np.abs(np.fft.rfft(y * np.hanning(len(y)), 1 << 20)); f = 440 * 2 ** ((guess - 69) / 12); B = []
    for k in range(1, 7):
        a, b = (int(f * k * q * (1 << 20) / SR) for q in (.972, 1.028)); i = a + int(np.argmax(S[a:b])); B.append((S[i], guess + 12 * np.log2(i * SR / (1 << 20) / (f * k))))
    top = max(B)[0]; return float(np.median([p for a, p in B if a > top * .03]))

def rumble(x, m):
    """Enlève le grondement de la pièce sous la note (il fausse aussi la mesure de hauteur)."""
    return sosfilt(butter(3, min(90, .6 * 440 * 2 ** ((m - 69) / 12)), 'high', fs=SR, output='sos'), x, axis=0)

def tonal(name, notes, layers, files_of, maxs, kbps, target, rr=2, comp=.5, plucked=False):
    """notes : [(nom, hauteur supposée)] ; layers : [(suffixe, vlo, vhi)] du doux au fort ; files_of(nom, couche) → fichiers,
    ou (fichier, écart) quand la prise est celle d'une note voisine."""
    zs, tun = [], []
    for nm, guess in notes:
        ref = None
        have = [i for i, (suf, *_r) in enumerate(layers) if files_of(nm, suf)]
        for li, (suf, vlo, vhi) in reversed(list(enumerate(layers))):
            if li not in have: continue
            if li == max(have): vhi = 127
            if li == min(have): vlo = 0
            for ri, f in enumerate(files_of(nm, suf)[:rr]):
                f, off = f if isinstance(f, tuple) else (f, 0)
                x = trim(rumble(read(f), guess), maxs=maxs, floor=-50, fade=.6)
                if ref is None:
                    v, ref = f0(x, guess); ref = ref if abs(ref - guess) < .6 else guess; tun.append((nm, float(round(ref, 2)), float(round(v, 2))))
                v, p = f0(x, round(ref) + off); p = p if abs(p - ref - off) < .4 else ref + off  # mesure douteuse (NaN compris) : hauteur de la nuance forte
                if plucked: p = fpeak(x, round(ref) + off)
                zs.append({'root': round(ref), 'vlo': vlo, 'vhi': vhi, 'rr': ri, 'tune': int(round((round(ref) - p) * 100)), 'li': li, 'x': x})
    print('  ', name, 'hauteurs', tun)
    roots = sorted({z['root'] for z in zs})
    lvl = lambda z: np.sqrt((z['x'][:19200] ** 2).mean())
    med = {li: np.median([lvl(z) for z in zs if z['li'] == li]) for li in range(len(layers))}
    top = med[len(layers) - 1]
    for z in zs:
        i = roots.index(z['root'])
        z['lo'] = 0 if i == 0 else (roots[i - 1] + z['root']) // 2 + 1; z['hi'] = 127 if i == len(roots) - 1 else (z['root'] + roots[i + 1]) // 2
        li = z.pop('li'); r = lvl(z)
        want = top * (med[li] / top) ** comp                   # écart entre nuances resserré : reste jouable au casque
        z['x'] = z['x'] * float(want * (r / med[li]) ** .4 / r)  # notes de même nuance rapprochées
    pk = max(np.abs(z['x']).max() for z in zs)
    for z in zs: z['x'] = z['x'] * .89 / pk
    hot = np.median([lvl(z) for z in zs if z['vlo'] <= 102 <= z['vhi']])
    gain = round(float(target / hot / ((.5 + .5 * .8 ** 1.3) * .93)), 3)
    a = [z for z in zs if z['rr'] == 0]; b = [z for z in zs if z['rr']]
    write(name, a, {'gain': gain}, kbps)
    if b: write(name + '-2', b, {}, kbps)
    print('   gain', gain)

if 'guitar' in WANT:
    D = f'{LIB}/karoryfer.black-and-green-guitars/Samples/green/ord/twang_'
    N = [(n + str(o), 12 * (o + 1) + PC[n] - 12) for o in range(3, 8) for n in PC if os.path.exists(f'{D}{n}{o}_f_rr1.wav')]
    tonal('guitar-clean', N[::3], [('p', 0, 50), ('mf', 51, 92), ('f', 93, 127)], lambda n, l: sorted(glob.glob(f'{D}{n}_{l}_rr*.wav')), 4.5, 112, TARGET['eguitar'])
if 'bass' in WANT:
    D = f'{LIB}/karoryfer.growlybass/sustain/'
    N = sorted({f.split('_')[0] for f in os.listdir(D)}, key=lambda n: (int(n[-1]), PC[n[:-1]]))
    tonal('bass-jazz', [(n, 12 * (int(n[-1]) + 1) + PC[n[:-1]] - 12) for n in N], [('pp', 0, 45), ('p', 46, 80), ('f', 81, 108), ('ff', 109, 127)], lambda n, l: sorted(glob.glob(f'{D}{n}_{l}_rr*.wav')), 4.5, 112, TARGET['ebass'])
if 'abass' in WANT:
    D = f'{LIB}/karoryfer.meatbass/Samples/pizz/'
    N = sorted({f.split('_')[0] for f in os.listdir(D) if not f.startswith('perc')}, key=lambda n: (int(n[-1]), PC[n[:-1]]))
    tonal('contrabass', [(n, 12 * (int(n[-1]) + 1) + PC[n[:-1]]) for n in N if n != 'c4'], [('vl1', 0, 45), ('vl2', 46, 78), ('vl3', 79, 106), ('vl4', 107, 127)], lambda n, l: sorted(glob.glob(f'{D}{n}_{l}_rr*.wav')), 3.5, 112, TARGET['abass'])
if 'rhodes' in WANT:
    D = f'{LIB}/jlearman.jRhodes3d/jRhodes3d-mono/'
    N = sorted({tuple(re.match(r'(A_(\d+)__\w+?)_\d\.', f).groups()) for f in os.listdir(D) if f.endswith('.flac')}, key=lambda x: x[1])
    def rf(n, l):
        for k in {'5': '5 4 2', '4': '4 5 2', '2': '2 1', '1': '1 2'}[l].split():
            if os.path.exists(f'{D}{n}_{k}.flac'): return [f'{D}{n}_{k}.flac']
        return []
    tonal('rhodes', [(n, int(m)) for n, m in N], [('5', 0, 48), ('4', 49, 80), ('2', 81, 108), ('1', 109, 127)], rf, 7, 112, TARGET['epiano'], rr=1)

# ───────────────────────────── guitares acoustiques et saturée ──

ST = {'LowE': 40, 'A': 45, 'D': 50, 'G': 55, 'B': 59, 'HighE': 64}
NN = ['C', 'Cs', 'D', 'Ds', 'E', 'F', 'Fs', 'G', 'Gs', 'A', 'As', 'B']

def meta_guitar(name, lib, tag, vels, top, maxs, target):
    """Guitares de Meta : chaque note sur sa corde de première position, comme joue un guitariste.
    Une seule prise par note : la 2e « prise » est la case voisine ramenée à la bonne hauteur (vrai son différent)."""
    def path(m, v):
        for s in reversed(ST):   # la corde la plus aiguë qui a la note
            f = f'{LIB}/meta/{lib}/INSGuitar{tag}_String{s}_Vel{v}_{NN[m % 12]}{m // 12 - 1}_01.wav'
            if m >= ST[s] and os.path.exists(f): return f
    N = list(range(40, top + 1, 3))
    takes = {(m, v): [(path(m, v), 0), (path(m + 1, v) or path(m - 1, v), 1 if path(m + 1, v) else -1)] for m in N for v in vels}
    tonal(name, [(m, m) for m in N], [(v, *r) for v, r in vels.items()], lambda m, v: takes[m, v], maxs, 96, target, plucked=True)

VEL3 = [(0, 55), (56, 98), (99, 127)]
if 'steel' in WANT: meta_guitar('steel', 'steel', 'Steel', dict(zip(['01', '02', '03'], VEL3)), 84, 5.0, TARGET['steel'])
if 'nylon' in WANT: meta_guitar('nylon', 'nylon', 'Nylon', dict(zip(['01Finger', '02Pick', '03Pick'], VEL3)), 79, 4.5, TARGET['nylon'])
if 'dist' in WANT:
    D = f'{LIB}/electric-guitar-FSBS-dist1/samples'
    fs = {os.path.basename(f): f for f in glob.glob(D + '/**/*.flac', recursive=True)}
    U = {'C': 0, 'C#': 1, 'D': 2, 'E': 4, 'F': 5, 'G': 7, 'G#': 8, 'A': 9, 'A#': 10, 'B': 11}
    N = sorted({(12 * (int(k.split('_')[0][-1]) + 1) + U[k.split('_')[0][:-1]], '_'.join(k.split('_')[:2])) for k in fs})
    tonal('distguitar', [(n, m) for m, n in N], [('_soft', 0, 80), ('', 81, 127)],
          lambda n, l: [(fs[k], 0) for k in sorted(fs) if re.fullmatch(re.escape(n + l) + r'_0\d\.flac', k)], 5.0, 96, TARGET['distguitar'], rr=2)

# ───────────────────────────── cordes et cuivres : sons tenus, en boucle ──

def reads(p):
    x, sr = sf.read(p, dtype='float64', always_2d=True)
    if x.shape[1] == 1: x = np.repeat(x, 2, 1)
    return resample_poly(x, 160, 147, axis=0) if sr == 44100 else x

def envl(x, win=.05):
    k = int(win * SR); m = np.concatenate([[0], np.cumsum((x ** 2).mean(1))]); i = np.arange(len(x))
    a = np.maximum(0, i - k // 2); b = np.minimum(len(x), i + k // 2); return np.sqrt((m[b] - m[a]) / (b - a))

def onset(x, at):
    """Coupe avant l'attaque : la note commence quand elle atteint `at` du niveau tenu (sinon elle sonne en retard)."""
    e = envl(x, .02); hold = np.median(e[e > e.max() * .3]); a = int(np.argmax(e > hold * at))
    half = a + int(np.argmax(e[a:] > hold * .5)); late = half - a > .09 * SR   # archet très lent : on entre dans la montée
    if late: a = half - int(.07 * SR)
    y = x[a:].copy(); n = int((.035 if late else .012) * SR); y[:n] *= (np.sin(np.linspace(0, np.pi / 2, n)) ** 2)[:, None]; return y

def shift(x, semi, vib=0):
    """Change la hauteur (et ajoute au besoin un vibrato qui s'installe) par lecture à vitesse variable."""
    from scipy.ndimage import map_coordinates
    t = np.arange(int(len(x) / 2 ** (semi / 12))) / SR
    c = semi + vib / 100 * np.sin(2 * np.pi * 5.2 * t) * np.clip((t - .35) / .7, 0, 1)
    pos = np.cumsum(2 ** (c / 12)) - 1; pos = pos[pos < len(x) - 2]
    return np.stack([map_coordinates(x[:, c_], [pos], order=3) for c_ in range(2)], 1)

def pitch(x, guess):
    m = x.mean(1); P = []     # médiane de plusieurs fenêtres : le vibrato et les coups d'archet ne faussent plus la mesure
    for t in np.arange(0, 2.6, .2):
        y = m[int(t * SR):int((t + 1.3) * SR)]
        if len(y) < .5 * SR: break
        v, p = f0(y, guess)
        if np.isfinite(p) and v > .1 and abs(p - guess) < .6: P.append((p, v))
    if not P: return None
    vm = max(v for _, v in P); return float(np.median([p for p, v in P if v > .7 * vm]))

def loop(x, longest=5.0, xf=.35):
    """Boucle de tenue : cherche deux endroits qui se ressemblent le plus, puis les fond l'un dans l'autre."""
    e = envl(x, .12); hold = np.median(e[int(.5 * SR):max(int(.6 * SR), int(.8 * len(e)))]); ok = np.nonzero(e > hold * .6)[0]
    end = min(ok[-1] - int(.12 * SR), int(longest * SR))
    # niveau de la tenue aplani en douceur : sinon la boucle « pompe »
    slow = envl(x, .45); g = (hold / np.maximum(slow, hold * .25)) ** .9; r = np.clip((np.arange(len(x)) / SR - .5) / .5, 0, 1)
    x = x * (1 + (g - 1) * r)[:, None]
    db_ = 20 * np.log10(envl(x, .2) + 1e-9)
    m = x.mean(1); X = int(xf * SR); best = (-99, 0, 0, 0); s0 = int(.7 * SR) + X
    if end - s0 < .9 * SR: X = int(.15 * SR); s0 = int(.45 * SR) + X
    for ee in range(end, max(end - int(.8 * SR), s0 + int(.8 * SR)), -int(.05 * SR)):
        w = m[ee - X:ee]; seg = m[s0 - X:ee - int(min(1.4 * SR, (end - s0) * .5))]
        if len(seg) <= X: continue
        n = 1 << int(np.ceil(np.log2(len(seg) + X))); cc = np.fft.irfft(np.fft.rfft(seg, n) * np.conj(np.fft.rfft(w, n)))[:len(seg) - X]
        cs = np.concatenate([[0], np.cumsum(seg ** 2)]); nr = np.sqrt((cs[X:X + len(cc)] - cs[:len(cc)]) * (w ** 2).sum()) + 1e-9
        d = db_[s0 - X:ee]; wob = (np.maximum.accumulate(d[::-1]) - np.minimum.accumulate(d[::-1]))[::-1][:len(cc)]   # le niveau bouge-t-il dans la boucle ?
        q = cc / nr - .06 * wob; k = int(np.argmax(q))
        if q[k] > best[0]: best = (float(q[k]), s0 + k, ee, float(cc[k] / nr[k]))
    _, s, ee, c = best
    t = np.linspace(0, np.pi / 2, X)[:, None]; a, b = np.cos(t), np.sin(t); nrm = 1 / np.sqrt(a * a + b * b + 2 * a * b * max(0, min(1, c)))
    y = x[:ee].copy(); y[ee - X:ee] = (a * x[ee - X:ee] + b * x[s - X:s]) * nrm
    return np.concatenate([y, x[s:s + int(.06 * SR)]]), [round(s / SR, 6), round(ee / SR, 6)], c

def held(name, spec, target, kbps=96, at=.12, longest=5.0, xf=.35, looped=True, maxs=1.6):
    """spec : { note : [couche, …] du doux au fort }, couche = (vlo, vhi, [prise, …]), prise = [(fichier, hauteur supposée, vibrato, gain, panoramique), …] mélangés."""
    cache = {}; zs = []; info = []
    def src(f, guess):
        if (f, guess) not in cache:
            x = onset(rumble(reads(f), guess), at); p = pitch(x, guess)
            if p is None: print('   ⚠ hauteur non mesurée', os.path.basename(f)); p = guess
            cache[f, guess] = (x, p)
        return cache[f, guess]
    for root, lays in spec.items():
        for li, (vlo, vhi, takes) in enumerate(lays):
            for ri, take in enumerate(takes):
                parts = []
                for f, guess, vib, g, pan in take:
                    x, p = src(f, guess); y = shift(x, root - p, vib); body = np.sqrt((y[int(.25 * SR):int(1.5 * SR)] ** 2).mean()) if looped else np.abs(y).max() * .3
                    parts.append(y * (g / body) * np.array([min(1, 1 - pan), min(1, 1 + pan)]))
                n = min(map(len, parts)) if looped else max(map(len, parts))
                y = sum(np.pad(p_[:n], ((0, n - len(p_[:n])), (0, 0))) for p_ in parts)
                z = {'root': root, 'vlo': vlo, 'vhi': vhi, 'li': li, 'nl': len(lays), 'raw': np.mean([np.sqrt((src(f, gu)[0][int((.25 if looped else 0) * SR):int((1.5 if looped else .4) * SR)] ** 2).mean()) for f, gu, *_ in take])}
                if len(takes) > 1: z['rr'] = ri
                if looped: y, z['loop'], c = loop(y, longest, xf); info.append(c)
                else: y = trim(y, maxs=maxs, floor=-50, fade=.3)
                z['x'] = y; zs.append(z)
    roots = sorted(spec); L = max(z['nl'] for z in zs); comp = .3 if L == 2 else .4   # peu de nuances : écart resserré, sinon le saut s'entend
    lvl = lambda z: np.sqrt((z['x'][int((.25 if looped else 0) * SR):int((1.5 if looped else .4) * SR)] ** 2).mean())
    full = [z for z in zs if z['nl'] == L]
    med = [np.median([z['raw'] for z in full if z['li'] == i]) for i in range(L)]
    print('  ', name, len(roots), 'notes ; nuances', [f'{20 * np.log10(m / med[-1]):+.1f} dB' for m in med], '; ressemblance des boucles', f'{np.median(info):.2f} (min {min(info):.2f})' if info else '-')
    for z in zs:
        i = roots.index(z['root']); li = z.pop('li'); nl = z.pop('nl'); z.pop('raw')
        z['lo'] = 0 if i == 0 else (roots[i - 1] + z['root']) // 2 + 1; z['hi'] = 127 if i == len(roots) - 1 else (z['root'] + roots[i + 1]) // 2
        ratio = min(1, med[li + L - nl] / med[-1]) ** comp
        z['x'] = z['x'] * (ratio / lvl(z)); z['tune'] = 0
    pk = max(np.abs(z['x']).max() for z in zs)
    for z in zs: z['x'] = z['x'] * .89 / pk
    hot = np.median([lvl(z) for z in zs if z['vlo'] <= 102 <= z['vhi']]); amp = (.5 + .5 * .8 ** 1.3) * .93 if L > 1 or len(zs) > len(roots) else .12 + .88 * .8 ** 1.6
    write(name, zs, {'gain': round(float(target / hot / amp), 3), **({'sustain': True} if looped else {})}, kbps)

V2 = [(0, 80), (81, 127)]; V3 = [(0, 58), (59, 98), (99, 127)]
def vsco(folder, rx, off, soft_loud):
    """{ hauteur : { nuance : [fichiers] } } d'un dossier VSCO ; off = écart d'octave entre le nom du fichier et la vraie note."""
    out = {}
    for f in sorted(glob.glob(f'{LIB}/VSCO-2-CE/{folder}/*.wav')):
        m = re.search(rx, os.path.basename(f)); n, o, v = m.groups()
        p = 12 * (int(o) + 1 + off) + PC2[n]; out.setdefault(p, {}).setdefault(soft_loud.index(v), []).append(f)
    return out
PC2 = {'C': 0, 'C#': 1, 'Db': 1, 'D': 2, 'D#': 3, 'Eb': 3, 'E': 4, 'F': 5, 'F#': 6, 'Gb': 6, 'G': 7, 'G#': 8, 'A': 9, 'A#': 10, 'B': 11}
RX = r'_([A-G]#?)(\d)_(v\d|p|f)'

def alone(S, vib=0, only=None, V=None):
    """Un instrument seul : ses propres notes, ses propres nuances."""
    spec = {}
    for p in sorted(S):
        if only and not only(p): continue
        q = [S[p][k] for k in sorted(S[p])]; n = len(q); R = [(0, 127)] if n == 1 else V2 if n == 2 else V3 if n == 3 else [(0, 45), (46, 80), (81, 108), (109, 127)]
        spec[p] = [(*R[i], [[(f, p, vib, 1, 0)] for f in fs[:1]]) for i, fs in enumerate(q)]
    return spec

def section(roots, plan, nl=2, takes=1):
    """Un ensemble : pour chaque note, plan(note) → [(banque, gain, panoramique, rang)] ; rang 0 = l'enregistrement le plus proche, 1 = le suivant."""
    spec = {}
    for r in roots:
        lays = []
        for li in range(nl):
            T = []
            for tk in range(takes):
                t = []
                for S, g, pan, rank in plan(r):
                    p = sorted(S, key=lambda q: (abs(q - r), q))[rank]
                    k = sorted(S[p]); fs = S[p][k[round(li * (len(k) - 1) / max(1, nl - 1))]]; t.append((fs[tk % len(fs)], p, 0, g, pan))
                T.append(t)
            lays.append((*(V2 if nl == 2 else V3)[li], T))
        spec[r] = lays
    return spec

if 'strings' in WANT or 'tremolo' in WANT or 'cello' in WANT or 'violin' in WANT:
    vln = vsco('Strings/Violin Section/susVib', RX, 1, ['v1', 'v2']); vla = vsco('Strings/Viola Section/susvib', RX, 1, ['v1', 'v2'])
    vc = vsco('Strings/Cello Section/susvib', RX, 1, ['v1', 'v3']); cb = vsco('Strings/Solo Contrabass/SusVib', RX, 1, ['v1', 'v3'])
if 'strings' in WANT:   # l'orchestre à cordes assis comme sur scène : violons à gauche, altos au centre, violoncelles et contrebasses à droite
    def plan(r):
        if r < 36: return [(cb, 1, .25, 0)]
        if r < 48: return [(vc, 1, .2, 0), (cb, .5, .3, 0)]
        if r < 56: return [(vc, 1, .2, 0), (vla, .7, -.1, 0)]
        if r < 66: return [(vln, .9, -.25, 0), (vla, .8, .1, 0), (vc, .4, .3, 0)]
        if r < 76: return [(vln, 1, -.25, 0), (vla, .5, .15, 0)]
        return [(vln, 1, -.25, 0), (vln, .6, .25, 1)]
    held('strings', section(range(28, 93, 4), plan), TARGET['strings'], xf=.5)
if 'pizz' in WANT:
    Z = [vsco('Strings/Violin Section/Pizz', RX, 1, ['v1', 'v2']), vsco('Strings/Viola Section/pizz', RX, 1, ['v1', 'v2']), vsco('Strings/Cello Section/pizzT', RX, 1, ['v1', 'v2']), vsco('Strings/Solo Contrabass/Pizz', RX, 1, ['v1', 'v3'])]
    def plan(r): return [(Z[3], 1, .2, 0)] if r < 36 else [(Z[2], 1, .15, 0)] if r < 52 else [(Z[1], 1, 0, 0)] if r < 58 else [(Z[0], 1, -.15, 0)]
    held('pizz', section(range(28, 90, 4), plan, takes=2), TARGET['pizz'], looped=False, at=.05)
if 'tremolo' in WANT:
    T = [vsco('Strings/Violin Section/Trem', RX, 1, ['v1', 'v2']), vsco('Strings/Viola Section/trem', RX, 1, ['v1', 'v2']), vsco('Strings/Cello Section/trem', RX, 1, ['v1', 'v2']), vsco('Strings/Solo Contrabass/Trem', RX, 1, ['v1', 'v2'])]
    # dans le grave le trémolo seul n'a presque pas de hauteur : une tenue en dessous la donne
    def plan(r): return [(T[3], .7, .2, 0), (cb, .8, .2, 0)] if r < 36 else [(T[2], .8, .15, 0), (vc, .5, .2, 0)] if r < 52 else [(T[1], 1, 0, 0), (T[2], .5, .2, 0)] if r < 60 else [(T[0], 1, -.2, 0), (T[1], .5, .15, 0)] if r < 72 else [(T[0], 1, -.15, 0)]
    held('tremolo', section(range(28, 90, 4), plan), TARGET['strings'], xf=.3, longest=4.5)
if 'violin' in WANT:
    held('violin', alone(vsco('Strings/Solo Violin/Arco Vib', RX, 0, ['p', 'f'])), TARGET['violin'], xf=.25)
if 'cello' in WANT:     # violoncelle solo (joué sans vibrato : ajouté ici) ; en dessous du do grave, contrebasse à l'archet (elle vibre déjà)
    S = {}
    for f in sorted(glob.glob(f'{LIB}/karoryfer-bigcat.cello/Samples/sus/*_d.wav')):
        n, o, v = re.match(r'([A-G]b?)(\d)_(p|mp|mf|f)_', os.path.basename(f)).groups(); S.setdefault(12 * (int(o) + 2) + PC2[n], {})[['p', 'mp', 'mf', 'f'].index(v)] = [f]
    held('cello', {**alone(cb, only=lambda p: p < 36), **{p: [(*V3[i], [[(S[p][k][0], p, 13, 1, 0)]]) for i, k in enumerate([0, 2, 3])] for p in sorted(S)}}, TARGET['cello'], xf=.25)
tp = tb = hn = tu = None
if {'trumpet', 'trombone', 'horn', 'tuba', 'brass'} & set(WANT):
    tp = vsco('Brass/Trumpet/sus', RX, 1, ['v1', 'v3']); tb = vsco('Brass/Tenor Trombone/sus', RX, 1, ['v1', 'v2', 'v3'])
    hn = vsco('Brass/F Horn/sus', RX, 1, ['v1', 'v2', 'v3', 'v4']); tu = vsco('Brass/Tuba/sus', RX, 1, ['v1', 'v2', 'v3'])
for n, S in (('trumpet', tp), ('trombone', tb), ('horn', hn), ('tuba', tu)):
    if n in WANT: held(n, alone(S), TARGET[n], xf=.25)
if 'brass' in WANT:     # section : deux trompettes, trombones, cors et tuba selon la hauteur
    def plan(r):
        if r < 41: return [(tu, 1, 0, 0), (tb, .8, .2, 0)]
        if r < 53: return [(tb, 1, .25, 0), (tb, .8, -.2, 1), (hn, .5, -.3, 0)]
        if r < 66: return [(tp, .9, -.25, 0), (tb, .9, .25, 0), (hn, .5, 0, 0)]
        if r < 78: return [(tp, 1, -.25, 0), (tp, .8, .25, 1), (hn, .3, 0, 0)]
        return [(tp, 1, -.2, 0), (tp, .7, .2, 1)]
    held('brass', section(range(30, 87, 4), plan, nl=2), TARGET['brass'], xf=.4)
