// MusiMix — écran « Harpe à accords » (façon Omnichord) : boutons d'accords à gauche, strumplate à droite,
// commandes comme sur l'instrument (Master, Sustain, Main/Sub, Tempo, rythme, accords, Real Time Control).

import { esc, icon, toast, dialog } from '../ui.js';
import { OmniEngine, ROOTS, ROOT_PC, TYPES, VOICES, RHYTHMS, zoneNotes, chordName, STRINGS } from './engine.js';
import { explain } from '../audio-core.js';

const KEY = 'mmx-omni';
const NOTE = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
const ROWS = ['M', 'm', '7'];
// mode clavier : rangée du milieu = touches blanches (Do4 → Sol5), rangée du haut = touches noires
const WHITE = [60, 62, 64, 65, 67, 69, 71, 72, 74, 76, 77, 79];
const BLACK = { 0: 61, 1: 63, 3: 66, 4: 68, 5: 70, 7: 73, 8: 75, 10: 78 };
const KB_DRUMS = ['kick', 'snare', 'hat', 'hatO', 'clap', 'tomH', 'tomL', 'cymbal', 'P', 'T', 'down', 'up'];
const KB_DRUM_LBL = { clave: 'Claves', rim: 'Rim', tomF: 'Tom basse', kick: 'Gr. caisse', snare: 'Caisse cl.', hat: 'Charley', hatO: 'Charley ouv.', clap: 'Clap', tomH: 'Tom aigu', tomL: 'Tom grave', cymbal: 'Cymbale', P: 'P · accord.', T: 'T · transp.', down: '↓', up: '↑' };
const PLATE_DRUMS = ['kick', 'kick', 'snare', 'snare', 'rim', 'clap', 'hat', 'hatO', 'tomF', 'tomL', 'tomH', 'clave', 'cymbal'];

/** Nom d'accord (« Am7 », « F#sus4 »…) → bouton de palette { pc, type }. */
function palOf(name, parseChord) {
  const c = parseChord(name);
  if (!c) return null;
  const I = new Set((c.intervals || []).map((x) => ((x % 12) + 12) % 12));
  let type = 'M';
  if (I.has(3) && I.has(6)) type = 'dim';
  else if (I.has(4) && I.has(8)) type = 'aug';
  else if (!I.has(3) && !I.has(4) && I.has(5)) type = 'sus4';
  else if (I.has(3) || c.minor) type = I.has(10) ? 'm7' : 'm';
  else if (I.has(11)) type = 'maj7';
  else if (I.has(10)) type = '7';
  else if (I.has(2)) type = 'add9';
  return { pc: c.root, type };
}

export class OmniView {
  constructor(app) {
    this.app = app;
    this.eng = new OmniEngine();
    try { Object.assign(this.eng.p, JSON.parse(localStorage.getItem(KEY) || '{}')); } catch { /* */ }
    this.vset = VOICES.findIndex((v) => v.id === this.eng.p.voice) >= 5 ? 1 : 0;
    this.rset = RHYTHMS.findIndex((v) => v.id === this.eng.p.rhythm) >= 5 ? 1 : 0;
    this.pressed = new Map(); // pointerId → { row, col }
    this.order = [];
    this.eng.p.palette ||= [];
    this.layout = localStorage.getItem('mmx-omni-layout') === 'pal' ? 'pal' : 'grid'; // grille d'accords ou palette perso
    this.palEdit = false;
    this.flip = localStorage.getItem('mmx-omni-flip') === '1';
  }

  /** Tablette / ordinateur : toutes les commandes du haut sur une seule ligne (réduites juste ce qu'il faut). */
  fitPanel() {
    const p = this.el?.querySelector('[data-r="panel"]');
    if (!p) return;
    p.style.zoom = '';
    p.classList.toggle('one-line', !this.phone);
    if (this.phone) return;
    for (let i = 0; i < 2; i++) {
      const need = p.scrollWidth, have = p.clientWidth;
      if (need <= have + 1) break;
      p.style.zoom = String(Math.max(0.55, (parseFloat(p.style.zoom) || 1) * have / need).toFixed(3));
    }
  }

  save() { try { localStorage.setItem(KEY, JSON.stringify(this.eng.p)); } catch { /* */ } }

  async open() {
    const el = document.createElement('section');
    el.className = 'view omni-view';
    this.el = el;
    el.innerHTML = `
      <header class="om-top">
        <button class="icon-btn" data-a="back" aria-label="Retour">${icon('back')}</button>
        <div class="om-brand"><b>Omnichord</b><small>accords · strumplate · rythmes</small></div>
        <div class="om-lcd"><span data-r="chord">—</span><small data-r="info"></small></div>
        <span class="om-beat" data-r="beat"></span>
        <button class="icon-btn" data-a="settings" aria-label="Réglages">${icon('settings')}</button>
      </header>
      <div class="om-quick" data-r="quick">
        <button class="om-q om-q-voice" data-q="voice"><small>VOICE</small><b data-r="q-voice"></b></button>
        <button class="om-q" data-q="rhythm"><small>RHYTHM</small><b data-r="q-rhythm"></b></button>
        <button class="om-q" data-q="auto"><small>CHORD</small><b data-r="q-auto"></b></button>
        <button class="om-q" data-q="hold"><small>HOLD</small><b data-r="q-hold"></b></button>
        <button class="om-q om-q-more" data-r="more" aria-label="Toutes les commandes">${icon('settings')}<b>Commandes</b></button>
      </div>
      <div class="om-panel" data-r="panel"></div>
      <div class="om-scrim" data-r="scrim"></div>
      <div class="om-main">
        <div class="om-left">
          <div class="om-mods" data-r="mods"></div>
          <div class="om-chords" data-r="chords"></div>
          <div class="om-songbox" data-r="songbox" hidden></div>
        </div>
        <div class="om-right">
          <div class="om-plate" data-r="plate"><div class="om-strings" data-r="strings"></div><span class="om-plate-lbl">STRUMPLATE</span></div>
          <button class="om-off" data-r="off">INSTANT OFF</button>
        </div>
      </div>
      <div class="om-start" data-r="start"><button class="btn primary">${icon('play')} Toucher pour démarrer le son</button></div>`;
    this.app.mount(el);
    window.__mmxOmni = this; // pour les tests
    // téléphone : mise en page dédiée (portrait = accords en 12 lignes × 3 colonnes)
    const fit = () => {
      const w = innerWidth, h = innerHeight;
      const phone = w < 760 || h < 560;
      const portrait = phone && h > w;
      const changed = phone !== this.phone || portrait !== this.portrait;
      this.phone = phone; this.portrait = portrait;
      el.classList.toggle('phone', phone); el.classList.toggle('portrait', portrait);
      if (changed && this.eng) { this.renderChords(); this.renderMods?.(); this.paintChord?.(); }
      this.fitPanel();
    };
    fit();
    this._onResize = fit;
    addEventListener('resize', fit);
    this.renderPanel(); this.renderChords(); this.renderStrings(); this.renderMods();
    this.fitPanel();
    this.bind();
    // l'audio ne démarre qu'après un premier toucher (règle des navigateurs)
    const start = async () => {
      await this.eng.init();
      await this.eng.resume();
      el.querySelector('[data-r="start"]')?.remove();
    };
    el.querySelector('[data-r="start"]').addEventListener('pointerdown', start, { once: true });
    el.addEventListener('pointerdown', () => { if (!this.eng.ctx) start(); else this.eng.resume(); }, { capture: true });
    this.eng.addEventListener('chord', () => this.paintChord());
    this.eng.addEventListener('note', (e) => this.flash(e.detail.i));
    this.eng.addEventListener('beat', (e) => this.beat(e.detail));
    this.eng.addEventListener('rhythm', () => this.paintPanel());
    this.eng.addEventListener('loaded', () => this.paintPanel());
    this.paintPanel();
    // morceau gardé de la dernière fois (palette « depuis un morceau »)
    if (this.eng.p.palSong) {
      import('../db.js').then(({ db }) => db.getSong(this.eng.p.palSong)).then((s) => { if (s && this.el?.isConnected) this.openSong(s); }).catch(() => {});
    }
  }

  close() {
    this.closeSong(true);
    try { this.eng.stopRhythm(); this.eng.ctx?.close(); } catch { /* */ }
    this.save();
  }

  // ───────────────────────────── panneau de commandes ──
  renderPanel() {
    const p = this.eng.p;
    const knob = (k, lbl) => `<div class="om-knob" data-k="${k}"><svg viewBox="0 0 48 48"><circle class="ok-b" cx="24" cy="24" r="17"/><path class="ok-t" d="${arc(0, 1)}"/><path class="ok-v"/><line class="ok-p" x1="24" y1="24" x2="24" y2="10"/></svg><span>${lbl}</span></div>`;
    const sel = (kind, list, set) => {
      const shift = `<button class="om-shift" data-shift="${kind}" title="Changer de rangée"><i class="${set ? '' : 'on'}"></i><i class="${set ? 'on' : ''}"></i></button>`;
      const btns = [0, 1, 2, 3, 4].map((i) => `<button class="om-sel" data-${kind}="${i}"><span class="${set ? '' : 'cur'}">${esc(list[i].label)}</span><span class="${set ? 'cur' : ''}">${esc(list[i + 5].label)}</span><em></em></button>`).join('');
      return shift + btns;
    };
    this.el.querySelector('[data-r="panel"]').innerHTML = `
      <div class="om-g"><h4>MASTER</h4>${knob('master', 'Volume')}</div>
      <div class="om-g"><h4>STRUMPLATE</h4><div class="om-row">${knob('sustain', 'Sustain')}${knob('main', 'Main')}${knob('sub', 'Sub')}</div></div>
      <div class="om-g om-wide"><h4>VOICE</h4><div class="om-row om-sels">${sel('voice', VOICES, this.vset)}</div></div>
      <div class="om-g"><h4>RHYTHM</h4><div class="om-row">${knob('tempo', 'Tempo')}${knob('rhythmVol', 'Volume')}</div></div>
      <div class="om-g om-wide"><h4>PATTERN</h4><div class="om-row om-sels">${sel('pattern', RHYTHMS, this.rset)}</div></div>
      <div class="om-g"><h4>CHORD</h4>${knob('chordVol', 'Volume')}</div>
      <div class="om-g"><h4>REAL TIME CONTROL</h4><div class="om-row om-rtc">
        <button class="om-tg" data-t="auto"><em></em><span>Chord<br>Manual / Auto</span></button>
        <button class="om-tg" data-t="hold"><em></em><span>Chord<br>Hold</span></button>
        <button class="om-tg" data-t="syncStart"><em></em><span>Rhythm<br>Start / Sync</span></button></div></div>
      <div class="om-g"><h4>KEYBOARD</h4><div class="om-row"><button class="om-tg" data-t="keyboard"><em></em><span>On</span></button></div></div>
      <div class="om-g"><h4>ESPACE</h4>${knob('reverb', 'Réverbe')}</div>`;
  }

  paintPanel() {
    const p = this.eng.p, el = this.el;
    if (!el) return;
    el.querySelectorAll('.om-knob').forEach((kn) => {
      const v = p[kn.dataset.k];
      kn.querySelector('.ok-v').setAttribute('d', v > 0.005 ? arc(0, v) : '');
      kn.querySelector('.ok-p').setAttribute('transform', `rotate(${-135 + 270 * v} 24 24)`);
      kn.title = kn.dataset.k === 'tempo' ? `${this.eng.bpm} bpm` : `${Math.round(v * 100)} %`;
    });
    el.querySelectorAll('[data-voice]').forEach((b) => b.classList.toggle('on', VOICES[+b.dataset.voice + this.vset * 5].id === p.voice));
    el.querySelectorAll('[data-pattern]').forEach((b) => b.classList.toggle('on', RHYTHMS[+b.dataset.pattern + this.rset * 5].id === p.rhythm));
    el.querySelectorAll('[data-shift]').forEach((b) => { const s = b.dataset.shift === 'voice' ? this.vset : this.rset; b.children[0].className = s ? '' : 'on'; b.children[1].className = s ? 'on' : ''; });
    el.querySelectorAll('.om-sel').forEach((b) => { const s = b.dataset.voice != null ? this.vset : this.rset; b.children[0].className = s ? '' : 'cur'; b.children[1].className = s ? 'cur' : ''; });
    const tg = (k, on, lbl) => { const b = el.querySelector(`[data-t="${k}"]`); if (b) { b.classList.toggle('on', on); if (lbl) b.querySelector('em').textContent = lbl; } };
    tg('auto', p.auto, p.auto ? 'AUTO' : 'MAN');
    tg('hold', p.hold);
    tg('syncStart', !p.syncStart || this.eng.running, p.syncStart ? (this.eng.running ? 'SYNC ▶' : 'SYNC') : 'START');
    tg('keyboard', p.keyboard);
    el.classList.toggle('kb', !!p.keyboard);
    const q = (r, t) => { const b = el.querySelector(`[data-r="${r}"]`); if (b) b.textContent = t; };
    q('q-voice', VOICES.find((x) => x.id === p.voice).label);
    q('q-rhythm', `${this.eng.running ? '■' : '▶'} ${RHYTHMS.find((r) => r.id === p.rhythm).label}`);
    q('q-auto', p.auto ? 'AUTO' : 'MAN');
    q('q-hold', p.hold ? 'ON' : 'OFF');
    el.querySelector('[data-q="rhythm"]')?.classList.toggle('on', this.eng.running);
    el.querySelector('[data-q="auto"]')?.classList.toggle('on', p.auto);
    el.querySelector('[data-q="hold"]')?.classList.toggle('on', p.hold);
    const v = VOICES.find((x) => x.id === p.voice);
    el.querySelector('[data-r="info"]').textContent = `${v.label} · ${RHYTHMS.find((r) => r.id === p.rhythm).label} ${this.eng.bpm} bpm${p.transpose ? ` · transp. ${p.transpose > 0 ? '+' : ''}${p.transpose}` : ''}${this.eng.loadingVoice ? ' · chargement du son…' : ''}${p.classic ? ' · Classic' : ''}`;
  }

  // ───────────────────────────── boutons d'accords ──
  renderChords() {
    const box = this.el.querySelector('[data-r="chords"]');
    const p = this.eng.p;
    if (p.keyboard) {
      const pos = (row, col) => (this.portrait ? `grid-row:${col + 1};grid-column:${row + 1}` : `grid-row:${row + 1};grid-column:${col + 1}`);
      const btn = (row, col, lbl, cls = '') => `<button class="om-cb ${cls}" data-row="${row}" data-col="${col}" style="${pos(row, col)}">${lbl}</button>`;
      let h = '';
      for (let c = 0; c < 12; c++) {
        if (BLACK[c] != null) h += btn(0, c, `<i>${NOTE[BLACK[c] % 12]}</i>`, 'kb-black');
        else h += `<span class="om-cb ghost" style="${pos(0, c)}"></span>`;
        h += btn(1, c, `<i>${NOTE[WHITE[c] % 12]}</i>`, 'kb-white');
        h += btn(2, c, `<i>${KB_DRUM_LBL[KB_DRUMS[c]]}</i>`, 'kb-drum');
      }
      box.innerHTML = h;
      this.showSongBox();
      return;
    }
    box.classList.toggle('pal', this.layout === 'pal');
    if (this.layout === 'pal') {
      const pal = p.palette;
      box.innerHTML = pal.length
        ? pal.map((c, i) => `<button class="om-cb om-pb ${c.type === 'm' || c.type === 'm7' ? 'r1' : c.type === 'M' || c.type === 'maj7' || c.type === 'add9' || c.type === 'sus4' ? 'r0' : 'r2'}" data-pal="${i}"><b>${chordName(c)}</b>${this.palEdit ? '<em class="om-del" data-del="1">✕</em>' : ''}</button>`).join('')
        : '<p class="om-palempty">Ta palette est vide : « ＋ Ajouter » un accord, ou « Depuis un morceau… » pour reprendre les accords d’une chanson.</p>';
      this.showSongBox();
      this.sv && (this.sv.i = -2) && this.songTime(this.sv.eng.currentTime);
      return;
    }
    this.showSongBox();
    let h = '';
    for (let r = 0; r < 3; r++) for (let c = 0; c < 12; c++) {
      const lbl = r === 0 ? `<b>${ROOTS[c]}</b>` : `<b>${ROOTS[c]}</b><i>${r === 1 ? 'm' : '7'}</i>`;
      h += `<button class="om-cb r${r}" data-row="${r}" data-col="${c}" aria-label="${ROOTS[c]}${r === 1 ? ' mineur' : r === 2 ? ' 7' : ''}">${lbl}</button>`;
    }
    box.innerHTML = h;
  }

  renderMods() {
    const box = this.el.querySelector('[data-r="mods"]');
    if (this.eng.p.keyboard) { box.innerHTML = '<span class="om-modnote">Mode clavier : rangée du milieu = touches blanches, en haut = touches noires, en bas = batterie. ↑ ↓ = octave ; P ou T + ↑ ↓ = accordage, transposition.</span>'; return; }
    const tabs = `<span class="om-tabs"><button data-lay="grid" class="${this.layout === 'grid' ? 'on' : ''}">Grille</button><button data-lay="pal" class="${this.layout === 'pal' ? 'on' : ''}">Ma palette</button></span>`;
    box.innerHTML = this.layout === 'grid'
      ? `${tabs}<span class="om-gest">${this.phone ? '' : 'Glisse sur un accord : '}<b>↑</b>maj7 <b>↓</b>m7 <b>←</b>sus4 <b>→</b>add9</span>`
      : `${tabs}<button class="om-mod${this.eng.p.palAuto ? ' on' : ''}" data-pa="auto" title="Auto : l’accord du morceau en cours se met tout seul, il ne reste qu’à gratter">Auto</button><button class="om-mod" data-pa="add" aria-label="Ajouter un accord">＋${this.phone ? '' : ' Ajouter'}</button><button class="om-mod" data-pa="song">${this.phone ? 'Morceau…' : 'Depuis un morceau…'}</button>${this.eng.p.palette.length ? `<button class="om-mod${this.palEdit ? ' on' : ''}" data-pa="edit" aria-label="Modifier la palette">${this.palEdit ? 'OK' : this.phone ? '✎' : 'Modifier'}</button>` : ''}`;
  }

  /** Accord d'un doigt posé (bouton de grille ou de palette), avec le type choisi en glissant. */
  entryChord(x) {
    const base = x.pal != null ? this.eng.p.palette[x.pal] : { pc: ROOT_PC[x.col], type: ['M', 'm', '7'][x.row] };
    if (!base) return null;
    return x.gest ? { pc: base.pc, type: x.gest } : { pc: base.pc, type: base.type };
  }

  resolveChord() {
    const all = [...this.pressed.values()];
    // mode Auto : sans doigt posé, c'est l'accord du morceau qui joue (un bouton touché passe devant, le temps de l'appui)
    if (!all.length) return this.eng.p.palAuto && this.layout === 'pal' ? this.autoChord || null : null;
    const lastAny = all[all.length - 1];
    if (lastAny.gest || lastAny.pal != null) return this.entryChord(lastAny);
    const list = all.filter((x) => x.row != null && !x.gest);
    if (!list.length) return this.entryChord(lastAny);
    const has = (r, c) => list.some((x) => x.row === r && x.col === c);
    const cols = [...new Set(list.map((x) => x.col))];
    const last = list[list.length - 1];
    if (cols.length === 1) {
      const c = cols[0];
      const M = has(0, c), mi = has(1, c), s7 = has(2, c);
      const type = M && mi && s7 ? 'aug' : M && mi ? 'dim' : M && s7 ? 'maj7' : mi && s7 ? 'm7' : M ? 'M' : mi ? 'm' : '7';
      return { pc: ROOT_PC[c], type };
    }
    if (cols.length === 2 && list.length === 2) {
      const mj = list.find((x) => x.row === 0);
      const other = list.find((x) => x !== mj);
      if (mj && other && (other.col === (mj.col + 11) % 12)) {
        if (other.row === 2) return { pc: ROOT_PC[mj.col], type: 'sus4' };
        if (other.row === 1) return { pc: ROOT_PC[mj.col], type: 'add9' };
      }
    }
    return { pc: ROOT_PC[last.col], type: ['M', 'm', '7'][last.row] };
  }

  updateChord() {
    const ch = this.resolveChord();
    if (ch) this.eng.setChord(ch);
    else if (!this.eng.p.hold) this.eng.setChord(null);
    this.paintChord();
  }

  paintChord() {
    const ch = this.eng.chord;
    this.el.querySelector('[data-r="chord"]').textContent = ch ? chordName(ch) : '—';
    this.el.querySelectorAll('.om-cb').forEach((b) => b.classList.toggle('down', [...this.pressed.values()].some((x) => (x.pal != null ? b.dataset.pal != null && x.pal === +b.dataset.pal : b.dataset.row != null && x.row === +b.dataset.row && x.col === +b.dataset.col))));
    this.renderStringLabels();
  }

  // ───────────────────────────── strumplate ──
  renderStrings() {
    const box = this.el.querySelector('[data-r="strings"]');
    box.innerHTML = Array.from({ length: STRINGS }, (_, i) => `<div class="om-str" data-i="${i}"><span></span></div>`).join('');
    box.classList.toggle('flip', this.flip);
    this.renderStringLabels();
  }

  renderStringLabels() {
    const ns = this.eng.p.keyboard ? null : zoneNotes(this.eng.chord, this.eng.p.transpose);
    this.el.querySelectorAll('.om-str').forEach((s) => {
      const i = +s.dataset.i;
      s.querySelector('span').textContent = this.eng.p.keyboard ? KB_DRUM_LBL[PLATE_DRUMS[i]] || PLATE_DRUMS[i] : ns?.length ? NOTE[ns[i] % 12] + (Math.floor(ns[i] / 12) - 1) : '';
    });
  }

  zoneAt(y) {
    const r = this.el.querySelector('[data-r="strings"]').getBoundingClientRect();
    let z = Math.floor(((y - r.top) / r.height) * STRINGS);
    z = Math.max(0, Math.min(STRINGS - 1, z));
    return this.flip ? STRINGS - 1 - z : z;
  }

  flash(i) {
    const s = this.el?.querySelector(`.om-str[data-i="${i}"]`);
    if (!s) return;
    s.classList.remove('hit'); void s.offsetWidth; s.classList.add('hit');
  }

  beat({ beat }) {
    const b = this.el?.querySelector('[data-r="beat"]');
    if (!b) return;
    const delay = Math.max(0, (this.eng.nextT - this.eng.ctx.currentTime) * 0);
    setTimeout(() => { b.classList.toggle('one', beat === 0); b.classList.remove('on'); void b.offsetWidth; b.classList.add('on'); }, delay);
  }

  // ───────────────────────────── gestes ──
  bind() {
    const el = this.el, eng = this.eng;
    el.querySelector('[data-a="back"]').addEventListener('click', () => this.app.go('#/'));
    el.querySelector('[data-a="settings"]').addEventListener('click', () => this.settings());
    const sheet = (on) => el.classList.toggle('show-panel', on ?? !el.classList.contains('show-panel'));
    el.querySelector('[data-r="scrim"]').addEventListener('pointerdown', (e) => { e.preventDefault(); sheet(false); });
    el.querySelector('[data-r="quick"]').addEventListener('click', (e) => {
      const b = e.target.closest('[data-q],[data-r="more"]'); if (!b) return;
      const k = b.dataset.q;
      if (!k || k === 'voice') { sheet(true); return; }
      if (k === 'rhythm') {
        if (eng.running) eng.stopRhythm();
        else { if (eng.p.rhythmVol < 0.05) eng.set('rhythmVol', 0.5); eng.startRhythm(); }
      } else eng.set(k, !eng.p[k]);
      if (k === 'hold' && !eng.p.hold && !this.pressed.size) eng.setChord(null);
      this.save(); this.paintPanel();
    });
    // boutons rotatifs
    el.querySelector('[data-r="panel"]').addEventListener('pointerdown', (e) => {
      const kn = e.target.closest('.om-knob');
      if (kn) {
        e.preventDefault(); try { kn.setPointerCapture(e.pointerId); } catch { /* */ }
        const k = kn.dataset.k, y0 = e.clientY, v0 = eng.p[k];
        const now = performance.now();
        if (now - (kn._last || 0) < 300) { const d = { master: 0.7, sustain: 0.8, main: 0.75, sub: 0.25, tempo: 0.5, rhythmVol: 0, chordVol: 0, reverb: 0.18 }[k]; eng.set(k, d); this.paintPanel(); this.save(); }
        kn._last = now;
        const mv = (ev) => { const v = Math.max(0, Math.min(1, v0 + (y0 - ev.clientY) / 160)); eng.set(k, v); this.paintPanel(); };
        const up = () => { kn.removeEventListener('pointermove', mv); this.save(); };
        kn.addEventListener('pointermove', mv);
        kn.addEventListener('pointerup', up, { once: true });
        kn.addEventListener('pointercancel', up, { once: true });
        return;
      }
      const sh = e.target.closest('[data-shift]');
      if (sh) { if (sh.dataset.shift === 'voice') this.vset ^= 1; else this.rset ^= 1; this.paintPanel(); return; }
      const vb = e.target.closest('[data-voice]');
      if (vb) { eng.set('voice', VOICES[+vb.dataset.voice + this.vset * 5].id); this.save(); this.paintPanel(); return; }
      const pb = e.target.closest('[data-pattern]');
      if (pb) { eng.set('rhythm', RHYTHMS[+pb.dataset.pattern + this.rset * 5].id); this.save(); this.paintPanel(); return; }
      const t = e.target.closest('[data-t]');
      if (t) {
        const k = t.dataset.t;
        if (k === 'syncStart') {
          if (eng.p.syncStart) { eng.set('syncStart', false); eng.startRhythm(); } else { eng.p.syncStart = true; }
        } else eng.set(k, !eng.p[k]);
        if (k === 'keyboard') { eng.instantOff(); this.pressed.clear(); this.renderChords(); this.renderMods(); this.renderStringLabels(); }
        if (k === 'hold' && !eng.p.hold && !this.pressed.size) eng.setChord(null);
        this.save(); this.paintPanel();
      }
    });
    el.querySelector('[data-r="panel"]').addEventListener('wheel', (e) => {
      const kn = e.target.closest('.om-knob'); if (!kn) return;
      e.preventDefault(); const k = kn.dataset.k; eng.set(k, Math.max(0, Math.min(1, eng.p[k] - Math.sign(e.deltaY) * 0.03))); this.paintPanel(); this.save();
    }, { passive: false });
    // grille / palette
    el.querySelector('[data-r="mods"]').addEventListener('click', (e) => {
      const t = e.target.closest('[data-lay]');
      if (t) { this.layout = t.dataset.lay; this.palEdit = false; try { localStorage.setItem('mmx-omni-layout', this.layout); } catch { /* */ } this.pressed.clear(); this.renderMods(); this.renderChords(); return; }
      const a = e.target.closest('[data-pa]')?.dataset.pa;
      if (a === 'auto') {
        this.eng.p.palAuto = !this.eng.p.palAuto; this.save(); this.renderMods();
        if (this.eng.p.palAuto) { if (this.sv) { this.sv.i = -2; this.songTime(this.sv.eng.currentTime || 0); } else toast('Auto : choisis un morceau (« Depuis un morceau… ») et lance-le : l’accord se mettra tout seul', 5000); }
        else { this.autoChord = null; this.updateChord(); }
        return;
      }
      if (a === 'add') this.palAdd();
      else if (a === 'song') this.palFromSong();
      else if (a === 'edit') { this.palEdit = !this.palEdit; this.renderMods(); this.renderChords(); }
    });
    // boutons d'accords (multi-touche)
    const chords = el.querySelector('[data-r="chords"]');
    chords.addEventListener('pointerdown', (e) => {
      const pb = e.target.closest('.om-pb[data-pal]');
      if (pb && !eng.p.keyboard) {
        e.preventDefault();
        const i = +pb.dataset.pal;
        if (this.palEdit) { if (e.target.closest('[data-del]')) { eng.p.palette.splice(i, 1); this.save(); this.renderChords(); this.renderMods(); } return; }
        this.pressed.set(e.pointerId, { pal: i, x0: e.clientX, y0: e.clientY, b: pb });
        pb.classList.add('down');
        this.updateChord();
        return;
      }
      const b = e.target.closest('.om-cb[data-row]'); if (!b) return;
      e.preventDefault();
      try { b.releasePointerCapture?.(e.pointerId); } catch { /* */ }
      const row = +b.dataset.row, col = +b.dataset.col;
      if (eng.p.keyboard) return this.kbDown(e.pointerId, row, col, b);
      this.pressed.set(e.pointerId, { row, col, x0: e.clientX, y0: e.clientY, b });
      this.updateChord();
    });
    const upChord = (e) => {
      if (!this.pressed.has(e.pointerId) && !this.kbHeld?.has(e.pointerId)) return;
      if (eng.p.keyboard) return this.kbUp(e.pointerId);
      const x = this.pressed.get(e.pointerId);
      if (x?.b) { delete x.b.dataset.g; x.b.classList.remove('down'); }
      this.pressed.delete(e.pointerId);
      this.updateChord();
    };
    for (const ev of ['pointerup', 'pointercancel']) window.addEventListener(ev, upChord);
    // glisser sur un accord : ↑ maj7, ↓ m7, ← sus4, → add9 (revenir au centre annule)
    this._onGest = (e) => {
      const cur = this.pressed.get(e.pointerId);
      if (!cur || eng.p.keyboard || cur.pal != null) return; // pas de glisser dans « Ma palette » : l'accord reste celui du bouton
      const dx = e.clientX - cur.x0, dy = e.clientY - cur.y0, d = Math.hypot(dx, dy);
      const th = this.phone ? 18 : 24;
      let g = cur.gest || null;
      if (d < th * 0.5) g = null;
      else if (d >= th) g = Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'add9' : 'sus4') : dy < 0 ? 'maj7' : 'm7';
      if (g !== (cur.gest || null)) {
        cur.gest = g;
        if (cur.b) { const base = this.entryChord({ ...cur, gest: null }); if (g && base) cur.b.dataset.g = chordName({ pc: base.pc, type: g }); else delete cur.b.dataset.g; }
        this.updateChord();
      }
    };
    window.addEventListener('pointermove', this._onGest);
    // strumplate
    const plate = el.querySelector('[data-r="plate"]');
    this.fingers = new Map();
    plate.addEventListener('pointerdown', (e) => {
      e.preventDefault(); try { plate.setPointerCapture(e.pointerId); } catch { /* */ }
      const z = this.zoneAt(e.clientY);
      this.fingers.set(e.pointerId, z);
      if (eng.p.keyboard) { eng.drum(PLATE_DRUMS[z]); this.flash(z); return; }
      if (!eng.chord) { this.hint(); return; }
      eng.strum(z, { hold: true });
    });
    plate.addEventListener('pointermove', (e) => {
      if (!this.fingers.has(e.pointerId)) return;
      const evs = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
      for (const ev of evs.length ? evs : [e]) {
        const last = this.fingers.get(e.pointerId), z = this.zoneAt(ev.clientY);
        if (z === last) continue;
        if (eng.p.keyboard) { eng.drum(PLATE_DRUMS[z]); this.flash(z); this.fingers.set(e.pointerId, z); continue; }
        eng.unhold(last);
        const step = z > last ? 1 : -1;
        for (let i = last + step; i !== z; i += step) eng.strum(i, { hold: false });
        eng.strum(z, { hold: true });
        this.fingers.set(e.pointerId, z);
      }
    });
    const upPlate = (e) => { const z = this.fingers.get(e.pointerId); if (z == null) return; this.fingers.delete(e.pointerId); if (!eng.p.keyboard) eng.unhold(z); };
    plate.addEventListener('pointerup', upPlate); plate.addEventListener('pointercancel', upPlate);
    // Instant OFF
    el.querySelector('[data-r="off"]').addEventListener('pointerdown', (e) => {
      e.preventDefault();
      if (eng.p.keyboard) { eng.drum('clap'); return; }
      if (!eng.p.syncStart) { toast('Instant OFF ne coupe pas le rythme en mode Start : repasse en Sync Start', 3000); }
      eng.instantOff(); this.pressed.clear(); this.paintChord(); this.paintPanel();
    });
    // clavier d'ordinateur : quelques raccourcis
    this._onKey = (e) => {
      if (e.target.closest?.('input,select,textarea')) return;
      if (e.key === ' ') { e.preventDefault(); eng.instantOff(); this.paintPanel(); }
    };
    document.addEventListener('keydown', this._onKey);
    const close0 = this.close.bind(this);
    this.close = () => { removeEventListener('pointermove', this._onGest); removeEventListener('resize', this._onResize); document.removeEventListener('keydown', this._onKey); for (const ev of ['pointerup', 'pointercancel']) window.removeEventListener(ev, upChord); close0(); };
  }

  hint() {
    if (this._hinted && Date.now() - this._hinted < 4000) return;
    this._hinted = Date.now();
    toast('Choisis d’abord un accord (boutons de gauche), puis gratte la strumplate', 3000);
  }

  // ── mode clavier
  kbDown(pid, row, col, b) {
    const eng = this.eng;
    this.kbHeld ||= new Map();
    b.classList.add('down');
    if (row === 2) {
      const d = KB_DRUMS[col];
      this.kbHeld.set(pid, { fn: d, b });
      if (d === 'up' || d === 'down') {
        const dir = d === 'up' ? 1 : -1;
        const fnHeld = [...this.kbHeld.values()].find((x) => x.fn === 'P' || x.fn === 'T');
        const both = [...this.kbHeld.values()].filter((x) => x.fn === 'up' || x.fn === 'down').length === 2;
        if (fnHeld?.fn === 'P') { eng.set('tune', both ? 0 : Math.max(-6, Math.min(6, eng.p.tune + dir))); eng.keyOn(69); setTimeout(() => eng.keyOff(69), 600); toast(`Accordage : La = ${440 + eng.p.tune} Hz`, 1500); }
        else if (fnHeld?.fn === 'T') { eng.set('transpose', both ? 0 : Math.max(-6, Math.min(6, eng.p.transpose + dir))); toast(`Transposition : ${eng.p.transpose > 0 ? '+' : ''}${eng.p.transpose} demi-ton${Math.abs(eng.p.transpose) > 1 ? 's' : ''}`, 1500); }
        else { eng.p.octave = both ? 0 : Math.max(-1, Math.min(1, eng.p.octave + dir)); toast(['Octave basse', 'Octave normale', 'Octave haute'][eng.p.octave + 1], 1200); }
        this.save(); this.paintPanel();
      } else if (d === 'P') toast(`Accordage : La = ${440 + eng.p.tune} Hz (garde P et appuie sur ↑ ↓)`, 2000);
      else if (d === 'T') toast(`Transposition : ${eng.p.transpose} (garde T et appuie sur ↑ ↓)`, 2000);
      else eng.drum(d);
      return;
    }
    const m = row === 1 ? WHITE[col] : BLACK[col];
    if (m == null) return;
    eng.keyOn(m);
    this.kbHeld.set(pid, { m, b });
  }

  kbUp(pid) {
    const h = this.kbHeld?.get(pid);
    if (!h) return;
    this.kbHeld.delete(pid);
    h.b?.classList.remove('down');
    if (h.m != null) this.eng.keyOff(h.m);
  }

  // ───────────────────────────── palette ──
  palAdd() {
    const order = ROOT_PC.map((pc, i) => [pc, ROOTS[i]]).sort((a, b) => a[0] - b[0]);
    const tl = { M: 'majeur', m: 'mineur', 7: '7', maj7: 'maj7', m7: 'm7', dim: 'dim', aug: 'aug', sus4: 'sus4', add9: 'add9' };
    const d = dialog(`<div class="dlg om-set"><h2>Ajouter un accord</h2>
      <label>Note <select name="pc">${order.map(([pc, n]) => `<option value="${pc}">${n}</option>`).join('')}</select></label>
      <label>Type <select name="type">${Object.keys(TYPES).map((t) => `<option value="${t}">${tl[t]}</option>`).join('')}</select></label>
      <div class="actions"><button class="btn ghost" data-close="">Annuler</button><button class="btn primary" data-close="ok">Ajouter</button></div></div>`);
    d.done.then((v) => {
      if (v !== 'ok') return;
      const pc = +d.el.querySelector('[name="pc"]').value, type = d.el.querySelector('[name="type"]').value;
      const pal = this.eng.p.palette;
      if (pal.length >= 16) { toast('16 accords maximum dans la palette', 2500); return; }
      if (!pal.some((c) => c.pc === pc && c.type === type)) pal.push({ pc, type });
      this.save(); this.renderChords(); this.renderMods();
    });
  }

  async palFromSong() {
    const { db } = await import('../db.js');
    const songs = (await db.allSongs()).filter((s) => s.doc?.lines?.length || s.detectedChords?.length).sort((a, b) => (a.title || '').localeCompare(b.title || ''));
    if (!songs.length) { toast('Aucun morceau avec des accords dans ta bibliothèque', 3000); return; }
    const d = dialog(`<div class="dlg om-set"><h2>Accords d’un morceau</h2><p class="note">La palette prendra les accords du morceau choisi (16 au plus).</p>
      <div class="om-songs">${songs.map((s) => `<button class="om-song" data-close="${esc(s.id)}">${esc(s.title || 'Sans titre')}${s.artist ? `<small>${esc(s.artist)}</small>` : ''}</button>`).join('')}</div>
      <div class="actions"><button class="btn ghost" data-close="">Annuler</button></div></div>`);
    const id = await d.done;
    const song = songs.find((s) => s.id === id);
    if (!song) return;
    const [{ uniqueChords }, { parseChord }] = await Promise.all([import('../render.js'), import('../theory.js')]);
    const names = uniqueChords(song.doc || { lines: [] }, (n) => n, song.detectedChords || []);
    const out = [];
    for (const n of names) {
      const pc = palOf(n, parseChord);
      if (!pc) continue;
      if (!out.some((x) => x.pc === pc.pc && x.type === pc.type)) out.push(pc);
      if (out.length >= 16) break;
    }
    if (!out.length) { toast('Pas d’accords lisibles dans ce morceau', 3000); return; }
    this.eng.p.palette = out;
    this.layout = 'pal'; try { localStorage.setItem('mmx-omni-layout', 'pal'); } catch { /* */ }
    this.save(); this.renderMods(); this.renderChords();
    toast(`${out.length} accords de « ${song.title} » dans ta palette · ▶ pour jouer avec le morceau`, 4000);
    this.eng.p.palSong = song.id; this.save();
    this.openSong(song);
  }

  // ───────────────────────────── le morceau sous la palette ──
  // lecture du morceau (ses pistes, son mixage), paroles et accords qui défilent,
  // et le bouton de l'accord du moment qui s'allume dans la palette (le suivant clignote)
  async openSong(song) {
    this.closeSong(true);
    const [{ Engine }, { renderSheet }, { chordTimeline }, { parseChord }, { db }] = await Promise.all([
      import('../engine.js'), import('../render.js'), import('../sheet.js'), import('../theory.js'), import('../db.js')]);
    const eng = new Engine();
    const tl = chordTimeline(song.doc || { lines: [] }, song.duration, song.detectedChords || [])
      .filter((c) => c.t != null).sort((a, b) => a.t - b.t)
      .map((c) => ({ ...c, pal: palOf(c.name, parseChord) }));
    const sv = { song, eng, tl, i: -2, line: null, ready: false };
    this.sv = sv;
    const box = this.el.querySelector('[data-r="songbox"]');
    box.innerHTML = `<div class="om-sb-bar">
        <button class="om-sb-play" data-sb="play" aria-label="Lecture">${icon('play')}</button>
        <div class="om-sb-mid"><b>${esc(song.title || 'Morceau')}</b><input type="range" data-sb="pos" min="0" max="${Math.max(1, song.duration || 1)}" step="0.1" value="0" aria-label="Position"></div>
        <span class="om-sb-time" data-sb="time">0:00</span>
        <label class="om-sb-vol" title="Volume du morceau"><small>Vol.</small><input type="range" data-sb="vol" min="0" max="1.5" step="0.05" value="${this.eng.p.palSongVol ?? 1}"></label>
        <button class="om-sb-mix" data-sb="mix" aria-label="Réglage des pistes"><svg class="i mix-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3v18M12 3v18M18 3v18"/><circle cx="6" cy="14" r="3" fill="var(--pink)"/><circle cx="12" cy="8" r="3" fill="var(--amber)"/><circle cx="18" cy="16" r="3" fill="var(--cyan)"/></svg><small>Pistes</small></button>
        <button class="om-sb-x" data-sb="close" aria-label="Fermer le morceau">${icon('close')}</button>
      </div>
      <div class="om-sb-body" data-sb="body">${song.doc?.lines?.length ? renderSheet(song.doc) : '<p class="note">Pas de paroles pour ce morceau.</p>'}</div>`;
    this.showSongBox();
    const q = (k) => box.querySelector(`[data-sb="${k}"]`);
    const fmt = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
    q('play').addEventListener('click', async () => {
      if (!sv.ready) { toast('Chargement du morceau…', 1500); return; }
      await eng.ensureContext(); eng.toggle();
    });
    q('mix').addEventListener('click', () => this.songMixer());
    q('close').addEventListener('click', () => { this.closeSong(); this.eng.p.palSong = null; this.save(); });
    const pos = q('pos');
    pos.addEventListener('input', () => { eng.seek(+pos.value); sv.i = -2; this.songTime(+pos.value); });
    q('vol').addEventListener('input', (e) => { eng.setMaster(+e.target.value); this.eng.p.palSongVol = +e.target.value; this.save(); });
    // toucher une ligne : la lecture repart de là
    q('body').addEventListener('click', (e) => {
      const ln = e.target.closest('.ln'); if (!ln) return;
      const li = +ln.dataset.li;
      const t = ln.dataset.s != null ? +ln.dataset.s : tl.find((c) => c.li === li)?.t;
      if (t == null) return;
      eng.seek(Math.max(0, t - 0.3)); sv.i = -2; this.songTime(t);
    });
    const paint = () => { q('play').innerHTML = icon(eng.playing ? 'pause' : 'play'); };
    eng.addEventListener('play', paint); eng.addEventListener('pause', paint); eng.addEventListener('ended', paint);
    eng.addEventListener('time', (e) => {
      const t = e.detail;
      if (document.activeElement !== pos) pos.value = t;
      q('time').textContent = fmt(t);
      this.songTime(t);
    });
    // pistes du morceau, avec le mixage enregistré
    const stems = [];
    for (const st of song.stems || []) {
      const blob = st.url ? null : await db.getBlob(st.blobId);
      if (!blob && !st.url) continue;
      const m = song.mix?.[st.id] || {};
      stems.push({ id: st.id, kind: st.kind, label: st.label, blob, url: st.url, vol: m.vol ?? 1, mute: !!m.mute, solo: !!m.solo, pan: m.pan || 0 });
    }
    if (this.sv !== sv) return;
    try {
      await eng.load(stems, { duration: song.duration });
      eng.setMaster(this.eng.p.palSongVol ?? 1);
      if (!song.duration && eng.duration) pos.max = eng.duration;
      sv.ready = true;
    } catch (err) { toast(`Morceau illisible : ${explain(err)}`, 4000); }
    if (!stems.length) toast('Ce morceau n’a pas de son : seules les paroles s’affichent', 3500);
  }

  /** Réglage des pistes du morceau (volume, couper, solo), gardé dans le mixage du morceau. */
  async songMixer() {
    const sv = this.sv;
    if (!sv) return;
    const [{ STEM_KINDS, sortStems }, { isEmptyStem }, { db }] = await Promise.all([import('../songs.js'), import('../levels.js'), import('../db.js')]);
    const song = sv.song;
    song.mix ||= {};
    const stems = sortStems(song.stems || []).filter((st) => !isEmptyStem(st));
    if (!stems.length) { toast('Ce morceau n’a pas de pistes'); return; }
    const m = (st) => (song.mix[st.id] ||= { vol: 1, mute: false, solo: false, pan: 0 });
    const d = dialog(`<div class="dlg om-mixdlg"><h2>Pistes du morceau</h2>
      ${stems.map((st) => `<div class="om-mx" data-id="${esc(st.id)}">
        <i style="background:${STEM_KINDS[st.kind]?.color || 'var(--c-other)'}"></i><b>${esc(st.label)}</b>
        <input type="range" min="0" max="1.5" step="0.05" value="${m(st).vol ?? 1}" aria-label="Volume ${esc(st.label)}">
        <button type="button" data-k="solo" class="${m(st).solo ? 'on' : ''}">S</button>
        <button type="button" data-k="mute" class="${m(st).mute ? 'on' : ''}">M</button></div>`).join('')}
      <p class="note">M = couper la piste · S = n’écouter qu’elle. Le réglage est gardé pour ce morceau.</p>
      <div class="actions"><button class="btn primary" data-close="">OK</button></div></div>`);
    let dirty = false;
    d.el.querySelectorAll('.om-mx').forEach((row) => {
      const st = stems.find((x) => x.id === row.dataset.id);
      row.querySelector('input').addEventListener('input', (e) => { m(st).vol = +e.target.value; sv.eng.setTrack(st.id, { vol: m(st).vol }); dirty = true; });
      row.querySelectorAll('button[data-k]').forEach((b) => b.addEventListener('click', () => {
        const k = b.dataset.k; m(st)[k] = !m(st)[k]; b.classList.toggle('on', m(st)[k]);
        sv.eng.setTrack(st.id, { [k]: m(st)[k] }); dirty = true;
      }));
    });
    await d.done;
    if (dirty) db.putSong(song).catch(() => {});
  }

  closeSong(silent = false) {
    const sv = this.sv;
    if (!sv) return;
    this.sv = null;
    this.autoChord = null;
    try { sv.eng.pause(); sv.eng.unload(); sv.eng.ctx?.close(); } catch { /* */ }
    const box = this.el?.querySelector('[data-r="songbox"]');
    if (box) box.innerHTML = '';
    this.el?.querySelectorAll('.om-pb.now, .om-pb.next').forEach((b) => b.classList.remove('now', 'next'));
    this.showSongBox();
    void silent;
  }

  showSongBox() {
    const box = this.el?.querySelector('[data-r="songbox"]');
    if (!box) return;
    const on = !!this.sv && this.layout === 'pal' && !this.eng.p.keyboard;
    box.hidden = !on;
    this.el.querySelector('.om-left')?.classList.toggle('with-song', on);
    if (!on && this.sv?.eng.playing) this.sv.eng.pause();
  }

  songTime(t) {
    const sv = this.sv;
    if (!sv || !sv.tl.length) return;
    let lo = 0, hi = sv.tl.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (sv.tl[m].t <= t + 0.06) lo = m + 1; else hi = m; }
    const i = lo - 1;
    if (i === sv.i) return;
    sv.i = i;
    const pal = this.eng.p.palette;
    const idx = (c) => (c?.pal ? pal.findIndex((x) => x.pc === c.pal.pc && x.type === c.pal.type) : -1);
    const cur = sv.tl[i];
    let next = null;
    for (let k = i + 1; k < sv.tl.length; k++) if (idx(sv.tl[k]) !== idx(cur)) { next = sv.tl[k]; break; }
    // mode Auto : l'accord du moment est « appuyé » tout seul
    if (this.eng.p.palAuto) {
      const k = idx(cur);
      this.autoChord = cur?.pal ? (k >= 0 ? { ...pal[k] } : { ...cur.pal }) : null;
      if (!this.pressed.size) this.updateChord();
    }
    const btns = this.el.querySelectorAll('.om-pb');
    btns.forEach((b) => b.classList.remove('now', 'next'));
    if (cur) btns[idx(cur)]?.classList.add('now');
    if (next && (next.t - t) < 4) btns[idx(next)]?.classList.add('next');
    const body = this.el.querySelector('[data-sb="body"]');
    if (!body) return;
    body.querySelectorAll('.c.cur').forEach((c) => c.classList.remove('cur'));
    if (!cur) return;
    body.querySelector(`.c[data-li="${cur.li}"][data-ci="${cur.ci}"], .cbar[data-li="${cur.li}"][data-ci="${cur.ci}"]`)?.classList.add('cur');
    if (sv.line !== cur.li) {
      sv.line = cur.li;
      body.querySelectorAll('.ln.now').forEach((l) => l.classList.remove('now'));
      const ln = body.querySelector(`.ln[data-li="${cur.li}"]`);
      if (ln) { ln.classList.add('now'); body.scrollTo({ top: Math.max(0, ln.offsetTop - body.clientHeight * 0.3), behavior: 'smooth' }); }
    }
  }

  // ───────────────────────────── réglages ──
  settings() {
    const p = this.eng.p;
    const d = dialog(`<div class="dlg om-set">
      <h2>Réglages de l’Omnichord</h2>
      <label>Son <select name="quality">
        <option value="auto" ${p.quality === 'auto' || !p.quality ? 'selected' : ''}>Automatique (ici : ${OmniEngine.autoLight() ? 'léger' : 'plein'})</option>
        <option value="full" ${p.quality === 'full' ? 'selected' : ''}>Plein : le plus joli son (téléphone costaud, tablette, PC)</option>
        <option value="light" ${p.quality === 'light' ? 'selected' : ''}>Léger : sûr, jamais saturé ni haché, sur n’importe quel téléphone</option>
      </select></label>
      <p class="note">Léger : un peu moins fort et un peu plus de délai, réverbe plus courte, 6 cordes qui sonnent à la fois. ${this.eng.ctx ? `En ce moment : <b>${this.eng.lightOn ? 'léger' : 'plein'}</b>.` : ''}</p>
      <label class="check"><input type="checkbox" name="classic" ${p.classic ? 'checked' : ''}> Batterie « Classic » : la vraie boîte à rythmes de l’OM-84 (enregistrée)</label>
      <label class="check"><input type="checkbox" name="flip" ${this.flip ? 'checked' : ''}> Strumplate : aigus en haut (par défaut, les graves sont en haut et on gratte vers soi)</label>
      <label>Transposition <select name="transpose">${Array.from({ length: 13 }, (_, i) => i - 6).map((v) => `<option value="${v}" ${v === p.transpose ? 'selected' : ''}>${v > 0 ? '+' : ''}${v} demi-ton${Math.abs(v) > 1 ? 's' : ''}</option>`).join('')}</select></label>
      <label>Accordage (La) <select name="tune">${Array.from({ length: 13 }, (_, i) => i - 6).map((v) => `<option value="${v}" ${v === p.tune ? 'selected' : ''}>${440 + v} Hz</option>`).join('')}</select></label>
      <p class="note">Sons omni1, omni2, basse du rythme et batterie Classic : vrais enregistrements d’un OM-84 par Benjamin Dehli (<a href="https://github.com/benjamindehli/omni-84" target="_blank" rel="noopener">Omni-84</a>, licence GPL 3.0), utilisés avec son accord. Merci Benjamin !</p>
      <p class="note">${esc(VOICES.find((v) => v.id === p.voice).note)}. Tape ou glisse sur la strumplate ; doigt posé = la note tient. Instant OFF coupe tout (en Sync Start).</p>
      <div class="actions"><button class="btn primary" data-close="">OK</button></div></div>`);
    d.el.addEventListener('change', (e) => {
      const n = e.target.name;
      if (n === 'classic') this.eng.set('classic', e.target.checked);
      if (n === 'quality') {
        this.eng.p.quality = e.target.value; this.save();
        if (this.eng.ctx) this.eng.reinit().then(() => toast(`Son ${this.eng.lightOn ? 'léger' : 'plein'}`, 2000)).catch(() => toast('Pris en compte en rouvrant l’Omnichord', 3000));
      }
      if (n === 'flip') { this.flip = e.target.checked; try { localStorage.setItem('mmx-omni-flip', this.flip ? '1' : '0'); } catch { /* */ } this.renderStrings(); }
      if (n === 'transpose' || n === 'tune') this.eng.set(n, +e.target.value);
      this.save(); this.paintPanel(); this.renderStringLabels();
    });
  }
}

function arc(p0, p1) {
  const a0 = (-135 + 270 * p0) * Math.PI / 180, a1 = (-135 + 270 * p1) * Math.PI / 180;
  const r = 21, cx = 24, cy = 24;
  const x0 = cx + r * Math.sin(a0), y0 = cy - r * Math.cos(a0), x1 = cx + r * Math.sin(a1), y1 = cy - r * Math.cos(a1);
  return `M${x0.toFixed(2)} ${y0.toFixed(2)}A${r} ${r} 0 ${Math.abs(a1 - a0) > Math.PI ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}
