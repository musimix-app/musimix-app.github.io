"""MusiMix — tests de fumée des parcours clés, à lancer avant chaque publication.

    python3 tests/smoke.py            (Chrome ou Chromium + « pip install playwright »)

Sert le dépôt en local, ouvre l'appli comme l'admin, et vérifie : démo, lecteur (Jouer / Travailler,
prompteur R20, import de prises R20), export R20 (projet), Omnichord, Piano (petit clavier), guide R20.
Toute erreur JavaScript de la page fait échouer le test.
"""
import functools, http.server, os, shutil, socketserver, struct, sys, tempfile, threading, time, wave, math
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
class Q(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
class S(socketserver.ThreadingTCPServer): allow_reuse_address = True
srv = S(('127.0.0.1', 0), functools.partial(Q, directory=ROOT)); PORT = srv.server_address[1]
threading.Thread(target=srv.serve_forever, daemon=True).start()
URL = f'http://127.0.0.1:{PORT}'
CHROME = shutil.which('google-chrome') or shutil.which('chromium') or shutil.which('chromium-browser')

results, errors = [], []
def check(name, ok, info=''):
    results.append((name, bool(ok), info)); print(('OK   ' if ok else 'ÉCHEC ') + name + (f' — {info}' if info else ''))

wavp = os.path.join(tempfile.mkdtemp(), 'REC05_01.WAV')
w = wave.open(wavp, 'wb'); w.setnchannels(1); w.setsampwidth(2); w.setframerate(44100)
w.writeframes(b''.join(struct.pack('<h', int(8000 * math.sin(i * 0.05))) for i in range(44100 * 2))); w.close()

import re as _re
_sw = _re.search(r"musimix-(\d+\.\d+\.\d+)", open(os.path.join(ROOT, 'sw.js'), encoding='utf-8').read()).group(1)
_vj = _re.search(r"APP_VERSION = '([^']+)'", open(os.path.join(ROOT, 'js/version.js'), encoding='utf-8').read()).group(1)
if _sw != _vj: print(f'ÉCHEC version : sw.js {_sw} ≠ js/version.js {_vj}'); sys.exit(1)
with sync_playwright() as p:
    b = p.chromium.launch(executable_path=CHROME, args=['--autoplay-policy=no-user-gesture-required', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'])
    ctx = b.new_context(viewport={'width': 1366, 'height': 900}, service_workers='block')
    pg = ctx.new_page()
    pg.on('pageerror', lambda e: errors.append(str(e)))
    acc = open(os.path.join(ROOT, 'js/access.js'), encoding='utf-8').read().replace('export async function resolve(app) {', "export async function resolve(app) { return { ok: true, role: 'admin' };")
    pg.route('**/js/access.js', lambda r: r.fulfill(body=acc, content_type='text/javascript'))

    pg.goto(URL + '/index.html#/biblio'); time.sleep(3)
    pg.click('[data-act="demo"], [data-a="demo"], button:has-text("démo")')
    try: pg.wait_for_selector('.strip [data-act="fx"]', timeout=60000, state='attached'); check('Démo chargée dans le lecteur', True)
    except Exception as e: check('Démo chargée dans le lecteur', False, str(e)[:80])
    time.sleep(1.5)

    mode0 = pg.evaluate("document.querySelector('.player').classList.contains('play-mode') || document.querySelector('.player').classList.contains('work')")
    pg.click('[data-act="work"]'); time.sleep(0.4)
    check('Bascule Jouer / Travailler', mode0 and pg.evaluate("document.querySelector('.player').className").count('work') + pg.evaluate("document.querySelector('.player').className").count('play-mode') == 1)

    pg.click('[data-act="menu"]'); time.sleep(0.4); pg.get_by_text('Prompteur pour la R20').click(); time.sleep(1)
    check('Prompteur : plein écran + son coupé', pg.evaluate("document.querySelector('.player').classList.contains('prompter')"))
    pg.keyboard.press('Escape'); time.sleep(0.5)
    check('Prompteur : sortie', not pg.evaluate("document.querySelector('.player').classList.contains('prompter')"))

    pg.click('[data-act="menu"]'); time.sleep(0.4); pg.get_by_text('Ma partie : Tout').click(); time.sleep(0.3)
    pg.get_by_role('menuitem', name='Batterie', exact=True).click(); time.sleep(1.5)
    check('Batterie : feuille de route', pg.evaluate("document.querySelectorAll('.road-row').length") > 0)
    pg.click('[data-mode="kit"]'); time.sleep(1)
    check('Batterie : kit', pg.evaluate("document.querySelectorAll('.kit-src option').length") > 1)
    pg.click('[data-act="menu"]'); time.sleep(0.4); pg.locator('.menu').get_by_text('Ma partie : Batterie').click(); time.sleep(0.3)
    pg.get_by_role('menuitem', name='Tout', exact=True).click(); time.sleep(0.6)
    check('Batterie : retour à la vue complète', pg.evaluate("document.querySelector('[data-mode].on').dataset.mode") == 'lyrics')

    n0 = pg.evaluate("document.querySelectorAll('.mixer .lbl-take').length")
    pg.click('[data-act="menu"]'); time.sleep(0.4)
    with pg.expect_file_chooser() as fc: pg.get_by_text('Importer mes prises de la R20').click()
    fc.value.set_files([wavp]); time.sleep(4)
    check('Import d’une prise R20', pg.evaluate("document.querySelectorAll('.mixer .lbl-take').length") > n0)

    r = pg.evaluate("""async () => {
      const { r20Project } = await import('/js/zoom.js');
      const t = new Uint8Array(await (await fetch('/assets/r20/template.r20prj')).arrayBuffer());
      const d = r20Project(t, [{ file: '01_VOIX.WAV', samples: 441000 }, { file: '02_GUITARE.WAV', samples: 441000 }]);
      const v = new DataView(d.buffer);
      return [d.length, String.fromCharCode(...d.subarray(7348, 7359)), v.getUint32(7348 + 84, true), d[21612 + 20 + 8]];
    }""")
    check('Export R20 : fichier de projet', r[0] == 421596 and r[1] == '01_VOIX.WAV' and r[2] == 2400 and r[3] == 1, str(r))

    pg.goto(URL + '/index.html#/harpe'); time.sleep(3)
    check('Omnichord s’ouvre', pg.evaluate("!!document.querySelector('.omni-view')"))

    pg.goto(URL + '/index.html#/tabs'); time.sleep(1.5)
    check('Tablatures : écran', pg.evaluate("!!document.querySelector('.tabs-view [data-a=\"add\"]')"))
    tex = pg.evaluate("import('/js/tabs-convert.js').then((m) => m.asciiToTex('HH|x-x-x-x-x-x-x-x-|\\nSD|----o-------o---|\\nBD|o-------o-------|'))")
    check('Tablatures : texte de batterie converti', 'percussion' in tex and tex.count('Snare (hit)') == 2)

    pg.evaluate("localStorage.setItem('mmx-access', JSON.stringify({ role: 'admin' }))")
    pg.goto(URL + '/piano.html'); time.sleep(3)
    pg.evaluate("() => (document.getElementById('btn-free') || document.getElementById('btn-free2'))?.click()"); time.sleep(1.5)
    pg.click('#free [data-f="k2"]'); time.sleep(0.5)
    check('Piano : petit clavier 2 octaves', '–' in (pg.inner_text('#free [data-f="oct"]') or ''))

    pg.goto(URL + '/index.html#/settings'); time.sleep(2.5)
    pg.click('[data-act="myr20"]'); time.sleep(0.6)
    check('Réglages → Ma Zoom R20', pg.evaluate("!!document.querySelector('.r20-d')"))
    # noyau audio : micro commun (accordeur), libération signalée, contexte partagé (accords du Composer)
    pg.goto(URL + '/index.html?core=1#/'); time.sleep(3)
    pg.evaluate("() => { window.__free = 0; window.addEventListener('mmx-mic-free', () => window.__free++); }")
    pg.click('[data-act="tuner"]'); time.sleep(2.5)
    n_open = pg.evaluate("import('/js/audio-core.js').then((m) => m.micInUse())")
    pg.keyboard.press('Escape'); time.sleep(3.5)
    check('Micro commun : ouvert puis libéré', n_open >= 1 and pg.evaluate("window.__free") >= 1, f'ouverts={n_open}')
    same = pg.evaluate("""async () => { const a = await import('/js/audio-core.js'); const c = await import('/js/compose.js'); await c.playChord('C', 'guitar'); return a.sharedContext() === a.sharedContext(); }""")
    check('Contexte audio partagé (accords)', same)
    msg = pg.evaluate("import('/js/audio-core.js').then((m) => m.explain({ name: 'NotReadableError', message: 'x' }))")
    check('Messages d’erreur clairs', 'autre appli' in msg, msg[:60])
    # synchro : renouvellement silencieux seulement quand c'est sans risque, sans écran d'accord
    r = pg.evaluate("""async () => {
      const sy = window.musimix?.sync; if (!sy) return 'pas de sync';
      const out = []; let went = 0; sy.connect = async () => { went++; };
      localStorage.setItem('musimix-gdrive', JSON.stringify({ enabled: true, token: 'x', exp: 0, email: 'a@b.c' }));
      location.hash = '#/looper'; await new Promise((r) => setTimeout(r, 300));
      out.push(sy.renewSilently());                       // écran de travail : non
      location.hash = '#/'; await new Promise((r) => setTimeout(r, 300));
      out.push(sy.renewSilently());                       // accueil : oui
      out.push(sy.renewSilently());                       // déjà tenté il y a moins de 10 min : non
      localStorage.removeItem('musimix-gdrive');
      return out.join(',') + ',' + went;
    }""")
    check('Synchro : reconnexion silencieuse prudente', r == 'false,true,false,1', r)
    pg.goto(URL + '/guide-r20.html'); time.sleep(1)
    check('Guide R20', 'Zoom R20' in pg.inner_text('h1'))
    b.close()

check('Aucune erreur JavaScript', not errors, '; '.join(errors[:3]))
srv.shutdown()
bad = [n for n, ok, _ in results if not ok]
print(f'\n{len(results) - len(bad)}/{len(results)} vérifications réussies.')
sys.exit(1 if bad else 0)
