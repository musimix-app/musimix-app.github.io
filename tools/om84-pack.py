# Fabrique les banques om84-*.ogg/json de l'Omnichord à partir d'Omni-84 (Benjamin Dehli, GPL 3.0).
import subprocess, json, os, sys, numpy as np
SRC='/home/claude/o84a/Samples'; OUT='/home/claude/musimix-app.github.io/assets/sounds'
names='C C# D D# E F F# G G# A A# B'.split()
def pc(n):  # '3C#' -> midi (preset numbering: octave 1 C = 36 for Chords/Bass ... real pitch = +12 for strings/bass)
    o=int(n[0]); return 12*(o+2)+names.index(n[1:])
def load(p):
    raw=subprocess.run(['ffmpeg','-v','error','-i',p,'-f','f32le','-ac','1','-ar','48000','-'],capture_output=True).stdout
    return np.frombuffer(raw,dtype=np.float32).copy()
def enc(x, br):
    # coupe le silence de la fin (-72 dB), petit fondu de 5 ms
    thr=10**(-72/20)*np.abs(x).max(); nz=np.where(np.abs(x)>thr)[0]; end=min(len(x), (nz[-1] if len(nz) else len(x))+480)
    x=x[:end].copy(); f=min(240,len(x)); x[-f:]*=np.linspace(1,0,f)
    r=subprocess.run(['ffmpeg','-v','error','-f','f32le','-ar','48000','-ac','1','-i','-','-c:a','libopus','-b:a',f'{br}k','-application','audio','-f','ogg','-'],input=x.astype(np.float32).tobytes(),capture_output=True)
    assert r.returncode==0, r.stderr
    return r.stdout
def pack(name, items, br, extra={}):
    blob=b''; zones=[]
    for root, path, lo, hi in items:
        b=enc(load(path), br); zones.append({'root':root,'lo':lo,'hi':hi,'vlo':1,'vhi':127,'o':len(blob),'l':len(b)}); blob+=b
    open(f'{OUT}/{name}.ogg','wb').write(blob)
    json.dump({'zones':zones, **extra}, open(f'{OUT}/{name}.json','w'), separators=(',',':'))
    print(name, len(zones), 'zones', round(len(blob)/1e6,2),'Mo')
# cordes : nom 1F# = Fa#3 (MIDI 54) mesuré
for v in (1,2):
    d=f'{SRC}/SonicStrings/Voice{v}'; items=[]
    for f in sorted(os.listdir(d)):
        if not f.endswith('.wav'): continue
        m=pc(f.split('_')[1][:-4])+12-12  # 1F# : 12*3+6=42 -> réel 54
        m=m+12
        items.append((m, f'{d}/{f}', m, m))
    items.sort(); items[0]=(items[0][0],items[0][1],21,items[0][3]); items[-1]=(items[-1][0],items[-1][1],items[-1][2],127)
    pack(f'om84-v{v}', items, 80, {'gain':1,'sustain':False})
# basse : Bass_0C = Do2 (36)
d=f'{SRC}/Bass'; items=[]
for f in os.listdir(d):
    n=f.split('_')[1][:-4]; m=12*(int(n[0])+3)+names.index(n[1:]); items.append((m,f'{d}/{f}',m,m))
items.sort(); items[0]=(items[0][0],items[0][1],21,items[0][3]); items[-1]=(items[-1][0],items[-1][1],items[-1][2],127)
pack('om84-bass', items, 64, {'gain':1,'sustain':False})
# batterie : un échantillon par note du preset (36…57)
import re
pre=open('/home/claude/o84a/Drums.dspreset').read(); items=[]
for root, path in re.findall(r'rootNote="(\d+)"[^>]*path="([^"]+)"', pre) or [(a,b) for b,a in re.findall(r'path="([^"]+)"[^>]*rootNote="(\d+)"', pre)]:
    items.append((int(root), '/home/claude/o84a/'+path, int(root), int(root)))
pack('om84-drums', sorted(items), 96, {'gain':1,'sustain':False})
