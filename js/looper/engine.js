// MusiMix Looper — moteur : couches audio calées sur un même tour, accompagnement intelligent
// (batterie, basse, nappe d'après les accords repérés), métronome, annuler / rétablir, sessions, export.

import { openInput, hasNativeInputs } from './capture.js';
import { analyzeFirstLoop, chordsOfLoop, muteTaps } from './analysis.js';
import { sharedBank } from '../keys/sounds.js';
import { parseChord } from '../theory.js';
import { db, uid } from '../db.js';

export const COLORS = ['#fe50ad', '#ffaf1b', '#1cc0ca', '#7c6cff', '#3fbf6a', '#ff7a45', '#4aa3ff', '#c86bfa'];
export const DRUM_STYLES = [['pop', 'Pop'], ['rock', 'Rock'], ['ballad', 'Ballade'], ['half', 'Demi-tempo'], ['funk', 'Funk'], ['shuffle', 'Shuffle'], ['bossa', 'Bossa'], ['reggae', 'Reggae'], ['waltz', 'Valse (3 temps)']];
export const BASS_STYLES = [['roots', 'Fondamentales'], ['eighths', 'Croches (pop-rock)'], ['octaves', 'Octaves (disco)'], ['walk', 'Walking (jazz)']];
export const PAD_SOUNDS = [['strings', 'Cordes'], ['pad', 'Nappe chaude'], ['choir', 'Chœur'], ['organ', 'Orgue'], ['epiano', 'Piano électrique'], ['polysynth', 'Synthé']];
export const KITS = [['drums', 'Studio'], ['drums-rock', 'Rock'], ['drums-linn', 'Années 80'], ['drums-cr78', 'Vintage'], ['drums-techno', 'Électro']];

const H8 = [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5], H16 = [...Array(16)].map((_, i) => i / 4), SW = [0, 0.67, 1, 1.67, 2, 2.67, 3, 3.67];
const DRUMS = {
  pop: [[0, 'kick'], [1, 'snare'], [2, 'kick'], [2.5, 'kick'], [3, 'snare'], ...H8.map((x) => [x, 'hat'])],
  rock: [[0, 'kick'], [1, 'snare'], [1.5, 'kick'], [2, 'kick'], [3, 'snare'], ...H8.map((x) => [x, 'open'])],
  ballad: [[0, 'kick'], [2, 'rim'], [2.5, 'kick'], ...[0, 1, 2, 3].map((x) => [x, 'hat'])],
  half: [[0, 'kick'], [2, 'snare'], ...H8.map((x) => [x, 'hat'])],
  funk: [[0, 'kick'], [0.75, 'kick'], [1, 'snare'], [2.5, 'kick'], [3, 'snare'], [3.75, 'snare'], ...H16.map((x) => [x, 'hat'])],
  shuffle: [[0, 'kick'], [1, 'snare'], [2, 'kick'], [3, 'snare'], ...SW.map((x) => [x, 'hat'])],
  bossa: [[0, 'kick'], [1.5, 'kick'], [2, 'kick'], [3.5, 'kick'], [0, 'rim'], [0.75, 'rim'], [1.5, 'rim'], [2.5, 'rim'], [3.25, 'rim'], ...H8.map((x) => [x, 'hat'])],
  reggae: [[2, 'kick'], [2, 'rim'], ...H8.map((x) => [x, 'hat'])],
  waltz: [[0, 'kick'], [1, 'hat'], [2, 'hat'], [1, 'snare'], [2, 'snare']],
};
const FILL = [[2, 'snare'], [2.5, 'snare'], [3, 'snare'], [3.25, 'snare'], [3.5, 'snare'], [3.75, 'snare']];
const DRUM_NOTE = { kick: 36, snare: 38, rim: 37, hat: 42, open: 46 };
const DRUM_VEL = { kick: 0.8, snare: 0.7, rim: 0.55, hat: 0.38, open: 0.4 };

const mod = (a, n) => ((a % n) + n) % n;

/** Style proposé d'après le tempo, la mesure et la densité du jeu. */
export function suggestStyle({ bpm, beatsPerBar, density = 1 }) {
  if (beatsPerBar === 3) return { drums: 'waltz', bass: 'roots' };
  if (bpm < 78) return { drums: density > 2.2 ? 'half' : 'ballad', bass: 'roots' };
  if (bpm > 128) return { drums: 'rock', bass: 'eighths' };
  return { drums: density > 3.4 ? 'funk' : 'pop', bass: density > 1.6 ? 'eighths' : 'roots' };
}

export class LoopEngine extends EventTarget {
  constructor() {
    super();
    this.ctx = null;
    this.tracks = [];
    this.undoStack = []; this.redoStack = [];
    this.state = 'idle'; // idle | countin | recFirst | analyzing | playing | stopped
    this.recording = null; // { kind: 'first'|'layer', from, chunks… }
    this.playing = false;
    this.bpm = 100; this.beatsPerBar = 4; this.bars = 4; this.L = 0; this.origin = 0;
    this.chords = []; this.key = null;
    this.prefs = { mode: 'metro', countIn: true, metro: false, metroRec: true, latencyMs: 0, layerStart: 'now', layerEnd: 'press', fills: true, fixedBars: 0, fixedBpm: 90, countBars: 1, kit: 'drums' };
    this.chunks = []; // derniers morceaux reçus (tampon de 3 s)
    this.level = 0;
    this.session = { id: uid(), name: 'Session du ' + new Date().toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' }), createdAt: Date.now() };
  }

  emit(type, detail) { this.dispatchEvent(new CustomEvent(type, { detail })); }
  changed() { this.emit('change'); this.saveSoon(); }

  async init() {
    if (this.ctx) return;
    // Android (tablette, carte son USB) : avec la plus petite marge (« interactive »), le son n'arrive pas à temps
    // et grésille. Une marge plus grande ne gêne pas : le retard est mesuré et compensé (prises calées sur ce que tu entends).
    const hint = this.prefs?.lowLatency || !/Android/i.test(navigator.userAgent) ? 'interactive' : 'playback';
    this.ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: hint });
    const c = this.ctx;
    Object.assign(this, mixBus(c));
    this.clickBus = c.createGain(); this.clickBus.gain.value = 0.5; this.clickBus.connect(c.destination);
  }
  resume() { if (this.ctx?.state === 'suspended') return this.ctx.resume(); }

  // ── entrée
  async setInput(input) {
    await this.init();
    if (this.inputHandle) { const h = this.inputHandle; this.inputHandle = null; await h.close().catch(() => {}); }
    if (this.input?.id !== input?.id) this.prefs.layerLag = null; // autre entrée : autre retard
    this.input = input;
    if (!input) return;
    this.inputHandle = await openInput(this.ctx, input, {
      onChunk: (data, rate, heardAt) => {
        const ch = { data: boost(this.prefs.lowCut === false ? data : lowCut(data, rate, this._lc ||= {}), this.prefs.inputGain), rate, t: heardAt - this.prefs.latencyMs / 1000 };
        this.chunks.push(ch);
        while (this.chunks.length && this.chunks[0].t < heardAt - 3) this.chunks.shift();
        if (this.recording) this.recording.chunks.push(ch);
      },
      onLevel: (v) => { this.level = Math.min(1, v * (+this.prefs.inputGain || 1)); },
    });
  }
  async closeInput() { if (this.inputHandle) { const h = this.inputHandle; this.inputHandle = null; await h.close().catch(() => {}); } }

  /** Temps (horloge de lecture) de ce que tu entends maintenant. */
  heardNow() {
    const c = this.ctx, ts = c.getOutputTimestamp ? c.getOutputTimestamp() : null;
    if (ts && ts.performanceTime > 0) return ts.contextTime + (performance.now() - ts.performanceTime) / 1000;
    return c.currentTime - (c.outputLatency || 0) - (c.baseLatency || 0);
  }

  /** Rend en un signal (fréquence du contexte) ce qui a été joué entre deux temps. */
  render(chunks, from, to) {
    const sr = this.ctx.sampleRate, n = Math.max(0, Math.round((to - from) * sr));
    const out = new Float32Array(n);
    for (const ch of chunks) {
      const len = ch.data.length, r = ch.rate;
      // ceil des deux côtés : chaque échantillon appartient à un seul morceau (avant : un trou d'un échantillon
      // à chaque raccord, soit un clic toutes les 43 ms)
      const ja = Math.max(0, Math.ceil((ch.t - from) * sr)), jb = Math.min(n, Math.ceil((ch.t + len / r - from) * sr));
      for (let j = ja; j < jb; j++) {
        const p = (from + j / sr - ch.t) * r, i = Math.floor(p), f = p - i;
        if (i >= len) continue;
        const a = ch.data[i] || 0, b = i + 1 < len ? ch.data[i + 1] : a;
        out[j] = a + (b - a) * f;
      }
    }
    return out;
  }

  get period() { return 60 / this.bpm; }
  get barDur() { return this.period * this.beatsPerBar; }
  get hasLoop() { return this.L > 0; }
  /** Position dans le tour (0…1) et numéro de temps pour l'affichage. */
  position(t = this.heardNow()) {
    if (!this.L) return { frac: 0, beat: 0, bar: 0 };
    const p = mod(t - this.origin, this.L);
    const beat = Math.floor(p / this.period);
    return { frac: p / this.L, beat: beat % this.beatsPerBar, bar: Math.floor(beat / this.beatsPerBar), sec: p };
  }

  // ── bouton principal
  async main() {
    await this.init(); await this.resume();
    if (this.state === 'analyzing') return;
    if (this.state === 'countin') { this.cancelRecording(); return; }
    if (this.recording?.kind === 'first' && this.heardNow() < this.recording.from) { this.cancelRecording(); return; } // appui pendant « 3, 2, 1 » : on annule
    if (this.recording) return this.stopRecording();
    if (this._opening) return;
    // micro libéré entre les prises (écouteurs Bluetooth) : on le rouvre d'abord
    let reopened = false;
    if (!this.inputHandle && this.input) {
      // le clic d'écoute se hacherait pendant la bascule des écouteurs : on le coupe, le décompte le remplace
      if (!this.hasLoop) { this.stopTicker(); this.previewing = false; }
      this._opening = true; this.state = 'opening'; this.changed();
      try { await this.setInput(this.input); await this.settleOutput(); reopened = true; }
      catch (err) { this.emit('error', 'Micro impossible à rouvrir : touche « Mic »'); }
      finally { this._opening = false; this.state = this.hasLoop ? (this.playing ? 'playing' : 'stopped') : 'idle'; this.changed(); }
      if (!reopened) return;
    }
    if (!this.hasLoop) { this.stopTicker(); this.previewing = false; return this.prefs.mode === 'metro' ? this.startFixed() : this.startFirst(); }
    if (!this.playing) this.play();
    return this.startLayer({ reopened });
  }

  /**
   * Après l'ouverture du micro, Android bascule les écouteurs Bluetooth en mode « appel » : pendant 1 à 3 s
   * la sortie son se coupe et repart (clics perdus, horloge qui saute). On attend que la sortie soit stable
   * avant de lancer le décompte : sinon le « 4, 3, 2, 1 » affiché ne correspond plus à ce que tu entends.
   */
  async settleOutput() {
    const c = this.ctx, wait = (ms) => new Promise((r) => setTimeout(r, ms));
    const bt = !!this.btSeen || !!this.inputHandle?.bt;
    const t0 = performance.now(), minMs = bt ? 1500 : 250, maxMs = bt ? 4000 : 1200;
    let ok = 0, last = null;
    while (performance.now() - t0 < maxMs) {
      await wait(100);
      if (c.state === 'suspended') { try { await c.resume(); } catch { /* */ } ok = 0; last = null; continue; }
      const ts = c.getOutputTimestamp?.();
      if (!ts || !(ts.performanceTime > 0)) { ok = performance.now() - t0 >= minMs ? ok + 1 : 0; if (ok >= 3) break; continue; }
      if (last) {
        // l'horloge de sortie doit avancer comme l'horloge réelle (à 15 ms près)
        const d = (ts.contextTime - last.contextTime) - (ts.performanceTime - last.performanceTime) / 1000;
        ok = Math.abs(d) < 0.015 && ts.contextTime > last.contextTime ? ok + 1 : 0;
      }
      last = ts;
      if (ok >= 5 && performance.now() - t0 >= minMs) break;
    }
  }

  /** Écouteurs Bluetooth : micro ouvert = écouteurs en mode « appel » (son étouffé). On le ferme quand tu ne fais qu'écouter. */
  get releaseMic() {
    const m = this.prefs.micRelease || 'auto';
    return m === 'on' || (m === 'auto' && !!this.btSeen && !hasNativeInputs());
  }
  idleMic(delay = 300) {
    clearTimeout(this._relT);
    if (!this.releaseMic) return;
    this._relT = setTimeout(() => { if (!this.recording && !this._opening && this.state !== 'countin' && this.releaseMic) this.closeInput(); }, delay);
  }

  startFirst() {
    if (!this.inputHandle) { this.emit('error', 'Choisis d’abord une entrée'); return; }
    clearTimeout(this._relT);
    // jeu libre : « 3, 2, 1, Go » (sans tempo imposé) pour partir proprement ; l'enregistrement commence au Go
    let from = this.heardNow();
    if (this.prefs.freeCount !== false) {
      const per = 0.75, t0 = Math.max(this.ctx.currentTime, from) + 0.08;
      for (let k = 0; k < 3; k++) this.click(t0 + k * per, false, true);
      this.click(t0 + 3 * per, true, true);
      from = t0 + 3 * per;
      this.countIn = { t0, origin: from, beats: 3, period: per, free: true };
      clearTimeout(this._cntT); this._cntT = setTimeout(() => { if (this.countIn?.free) { this.countIn = null; this.changed(); } }, (from - this.ctx.currentTime + 0.8) * 1000);
    }
    this.recording = { kind: 'first', from, chunks: [] };
    this.hqStart();
    this.state = 'recFirst';
    this.changed();
  }

  /** Métronome seul (avant l'enregistrement) : un clic par temps à partir de `from`. */
  metroTicker(from, { accentEvery = this.beatsPerBar } = {}) {
    this.stopTicker();
    const period = 60 / this.prefs.fixedBpm;
    let k = 0;
    const tick = () => {
      const horizon = this.ctx.currentTime + 0.25;
      while (from + k * period < horizon) { const t = from + k * period; if (t > this.ctx.currentTime - 0.01) this.click(t, k % accentEvery === 0); k++; }
      this._ticker = setTimeout(tick, 40);
    };
    tick();
  }
  stopTicker() { clearTimeout(this._ticker); this._ticker = null; }

  /** Écoute du tempo choisi, avant d'enregistrer. */
  async preview(on) {
    await this.init(); await this.resume();
    this.previewing = !!on;
    if (on) this.metroTicker(this.ctx.currentTime + 0.08); else this.stopTicker();
    this.emit('change');
  }

  /** Mode métronome : décompte (3, 2, 1, Go), puis enregistrement calé sur le tempo choisi. */
  async startFixed() {
    if (!this.inputHandle) { this.emit('error', 'Choisis d’abord une entrée'); return; }
    clearTimeout(this._relT);
    this.previewing = false;
    this.bpm = this.prefs.fixedBpm;
    const fixedBars = +this.prefs.fixedBars || 0;
    const t0 = this.ctx.currentTime + 0.15;
    const countBeats = Math.max(1, Math.round((+this.prefs.countBars || 1) * this.beatsPerBar));
    this.origin = t0 + countBeats * this.period;
    this.countIn = { t0, origin: this.origin, beats: countBeats, period: this.period };
    // clics : décompte, puis pendant l'enregistrement (au casque)
    this.metroTicker(t0);
    this.state = 'countin';
    if (fixedBars) {
      this.bars = fixedBars; this.L = this.bars * this.barDur;
      this.recording = { kind: 'fixed', from: this.origin - 0.05, chunks: [], to: this.origin + this.L };
      this.hqStart();
      clearTimeout(this._autoStop);
      this._autoStop = setTimeout(() => this.recording?.kind === 'fixed' && this.stopRecording(), (this.origin + this.L - this.ctx.currentTime) * 1000 + 220);
    } else {
      this.L = 0;
      this.recording = { kind: 'metro', from: this.origin, chunks: [] };
      this.hqStart();
    }
    this.changed();
    clearTimeout(this._cntT);
    this._cntT = setTimeout(() => { if (this.state === 'countin') { this.state = 'recording'; this.changed(); } }, (this.origin - this.ctx.currentTime) * 1000 + 60);
  }

  startLayer({ reopened = false } = {}) {
    if (!this.inputHandle) { this.emit('error', 'Choisis d’abord une entrée'); return; }
    clearTimeout(this._relT);
    let from = this.heardNow() - 0.03;
    // micro tout juste rouvert : rien n'a été entendu avant, la couche part à la mesure suivante
    if (reopened && this.prefs.layerStart === 'now') from = this.origin + Math.ceil((from + 0.05 - this.origin) / this.barDur) * this.barDur;
    if (this.prefs.layerStart === 'cycle') from = this.origin + Math.ceil((from - this.origin) / this.L) * this.L;
    else if (this.prefs.layerStart === 'bar') from = this.origin + Math.ceil((from - this.origin) / this.barDur) * this.barDur;
    // reprend ce qui est déjà dans le tampon (un appui un peu tardif ne coupe pas l'attaque)
    this.recording = { kind: 'layer', from, chunks: this.chunks.filter((c) => c.t + c.data.length / c.rate > from - 0.1) };
    this.hqStart();
    if (this.prefs.layerEnd === 'cycle') {
      const end = from + this.L;
      clearTimeout(this._autoStop);
      this._autoStop = setTimeout(() => this.recording?.kind === 'layer' && this.stopRecording(end), Math.max(0, (end - this.heardNow()) * 1000 + 180));
    }
    this.changed();
  }

  /** Qualité studio dans l'appli : la couche est refaite en 24 bits dès que le fichier est lu. */
  hqStart() { this._holes0 = this.inputHandle?.holes || 0; if (this.inputHandle?.hq) { this._hq = true; this.inputHandle.hqStart(); } else this._hq = false; }
  async hqTake() {
    if (!this._hq || !this.inputHandle?.hq) return null;
    this._hq = false;
    try { const h = await this.inputHandle.hqStop(); if (h) { h.t -= this.prefs.latencyMs / 1000; h.data = boost(this.prefs.lowCut === false ? h.data : lowCut(h.data, h.rate, {}), this.prefs.inputGain); } return h; } catch (e) { console.warn('[looper] 24 bits', e); return null; }
  }
  /** Remplace les données d'une couche au début de son prochain tour (sans coupure). */
  swapData(t, data) {
    Object.assign(t, { data, peaks: peaks(data, 160), ver: Date.now() });
    if (this.playing && t.src) {
      const c = this.ctx, len = t.mult * this.L;
      const when = this.origin + Math.ceil((c.currentTime + 0.15 - this.origin) / len) * len;
      const old = t.src;
      const b = c.createBuffer(1, data.length, c.sampleRate); b.copyToChannel(data, 0);
      const s = c.createBufferSource(); s.buffer = b; s.loop = true; s.connect(t.nodes.g);
      s.start(when, 0);
      try { old.stop(when); } catch { /* */ }
      t.src = s;
    }
    this.changed();
  }
  async upgrade(t, rec, to, kind, mult = 1) {
    const lost = this._lost || 0; this._lost = 0;
    const warn = () => { if (lost > 0.05) this.emit('error', `Le téléphone a perdu ${lost < 1 ? Math.round(lost * 1000) + ' ms' : lost.toFixed(1) + ' s'} de son du micro pendant cette prise (petits trous).${this.btSeen ? ' Les écouteurs Bluetooth en sont souvent la cause : essaie avec des écouteurs à fil.' : ' Ferme les autres applis et recommence.'}`); };
    const hq = await this.hqTake();
    if (!hq || !this.tracks.includes(t)) { if (hq?.direct || this.inputHandle?.kind === 'web') warn(); return; }
    // la prise 24 bits doit tomber exactement sur la prise analysée (16 bits) : sinon la boucle se décale
    // (début trop tard, blanc à la fin). On la cale dessus ; si elles ne se ressemblent pas, on garde la 16 bits.
    const ref = kind === 'first' ? this.first?.x : this.render(rec.chunks, rec.from, to);
    let x = this.render([hq], rec.from, to);
    if (!this.hasSound(x) || !ref) { if (hq.direct) warn(); return; }
    const { lag, score } = envLag(ref, x, this.ctx.sampleRate, 1.5);
    // prise analysée trouée : elle ressemble moins à la prise directe, on accepte un peu moins
    if (score < (hq.direct ? 0.45 : 0.6)) { if (hq.direct) warn(); return; }
    if (Math.abs(lag) > 0.004) x = this.render([{ ...hq, t: hq.t - lag }], rec.from, to);
    if (kind === 'first') {
      if (!this.first) return;
      this.first.x = muteTaps(x, this.first.sr, this.first.a?.taps);
      this.swapData(t, this.cutFirst().data);
    } else this.swapData(t, rotate(this.placeLayer(x, rec.from, mult).data, Math.round((t.shift || 0) * this.ctx.sampleRate)));
    t.hq = true;
    this.changed();
  }

  cancelRecording() { this.idleMic(400); if (this._hq) this.hqTake(); clearTimeout(this._autoStop); clearTimeout(this._cntT); this.countIn = null; if ((this.recording?.kind === 'fixed' || this.recording?.kind === 'metro') && !this.tracks.length) { this.stopTicker(); this.stop(); this.L = 0; } this.recording = null; this.state = this.hasLoop ? (this.playing ? 'playing' : 'stopped') : 'idle'; this.changed(); }

  async stopRecording(endAt) {
    const rec = this.recording;
    if (!rec) return;
    clearTimeout(this._autoStop);
    let to = endAt || rec.to || this.heardNow();
    // attend que les derniers morceaux arrivent (avec la carte son de l'appli, ils peuvent avoir plus d'1 s de retard)
    const cover = () => rec.chunks.reduce((m, ch) => Math.max(m, ch.t + ch.data.length / ch.rate), -Infinity);
    await new Promise((r) => setTimeout(r, rec.kind === 'first' ? 120 : 90));
    for (let w = 0; w < 25 && cover() < to - 0.01; w++) await new Promise((r) => setTimeout(r, 80));
    // toujours en retard : on s'arrête à ce qui est arrivé (plutôt qu'une fin de boucle muette)
    if (rec.chunks.length && cover() < to - 0.01) to = Math.max(rec.from + 0.5, cover());
    this.recording = null;
    // son du micro perdu pendant la prise (le téléphone n'a pas suivi) : on le dit, plutôt qu'une prise trouée sans explication
    const lost = ((this.inputHandle?.holes || 0) - (this._holes0 || 0)) / (this.inputHandle?.rate || 48000);
    // une prise directe va remplacer celle-ci (sans trous) : on ne prévient que si elle échoue (voir upgrade)
    this._lost = lost;
    if (lost > 0.05 && !this._hq) this.emit('error', `Le téléphone a perdu ${lost < 1 ? Math.round(lost * 1000) + ' ms' : lost.toFixed(1) + ' s'} de son du micro pendant cette prise (petits trous).${this.btSeen ? ' Les écouteurs Bluetooth en sont souvent la cause : essaie avec des écouteurs à fil.' : ' Ferme les autres applis et recommence.'}`);
    this.idleMic(400);
    if (rec.kind === 'first') return this.finishFirst(rec, to);
    if (rec.kind === 'metro') return this.finishMetro(rec, to);
    const x = this.render(rec.chunks, rec.from, to);
    if (rec.kind === 'fixed') {
      this.countIn = null;
      if (!this.hasSound(x)) { this.hqTake(); this.stopTicker(); this.emit('error', 'Rien entendu sur cette entrée : la boucle n’est pas gardée'); this.L = 0; this.state = 'idle'; this.changed(); return; }
      const t = this.placeLayer(x, rec.from, 1);
      await this.analyzeChords(t);
      this.startLoopFromRecording(t);
      this.upgrade(t, rec, to, 'layer', 1);
      return;
    }
    if (!this.hasSound(x)) { this.hqTake(); this.emit('error', 'Couche vide : rien n’a été entendu'); this.changed(); return; }
    const d = to - rec.from;
    const mult = d <= this.L * 1.5 ? 1 : Math.min(8, Math.round(d / this.L));
    const nt = this.placeLayer(x, rec.from, mult);
    if (this.prefs.autoAlign !== false) { const sec = this.autoAlign(nt, { learn: true }); this.emit('aligned', { sec, sure: this.lastAlign?.sure }); }
    this.addTrack(nt, true);
    this.upgrade(nt, rec, to, 'layer', mult);
  }

  /** Boucle enregistrée au métronome : le tempo et le début sont connus, MusiMix trouve le nombre de mesures. */
  async finishMetro(rec, to) {
    this.countIn = null;
    this.state = 'analyzing'; this.changed();
    // un peu après l'appui : la résonance de la dernière note se fond au début
    await new Promise((r) => setTimeout(r, 60));
    const sr = this.ctx.sampleRate;
    const end = Math.max(to, this.heardNow());
    // Tempo connu : on mesure le retard réel du son (carte son, tablette…) d'après tes attaques,
    // qui doivent tomber sur les temps. La boucle est recalée, et le retard retenu pour la suite.
    const lag = this.measureLag(rec, end);
    const x = this.render(rec.chunks, rec.from + lag, end + lag);
    const a = await analyzeFirstLoop(x, sr, { beatsPerBar: this.beatsPerBar, bpm: this.prefs.fixedBpm, start: 0 });
    if (a.error) { this.hqTake(); this.stopTicker(); this.state = 'idle'; this.emit('error', a.error); this.changed(); return; }
    this.checkBand(x, sr);
    this.first = { x, sr, a, start: 0, base: 0, fixedOrigin: true };
    this.bpm = this.prefs.fixedBpm; this.bars = a.bars; this.chords = a.chords; this.key = a.key;
    this.suggest = { ...suggestStyle({ bpm: this.bpm, beatsPerBar: this.beatsPerBar, density: a.density }), twice: a.twice };
    this.useCycle(a);
    this.L = this.bars * this.barDur;
    const t = this.cutFirst();
    this.startLoopFromRecording(t, { first: true });
    this.emit('analyzed', a);
    this.upgrade(t, { from: rec.from + lag }, end + lag, 'first');
  }

  /**
   * Retard (s) du son enregistré par rapport aux temps du métronome : + = le son arrive en retard.
   * Cherché entre −0,25 et +0,4 s ; appris (Latence) quand le résultat est net.
   */
  measureLag(rec, end) {
    const sr = this.ctx.sampleRate, pre = 0.3, per = 60 / this.prefs.fixedBpm;
    const x = this.render(rec.chunks, rec.from - pre, end);
    const H = Math.round(sr * 0.005), N = Math.floor(x.length / H);
    if (N < 100) return 0;
    const env = new Float32Array(N); let prevE = 0;
    for (let f = 0; f < N; f++) { let q = 0; for (let i = f * H; i < (f + 1) * H; i++) q += x[i] * x[i]; const e = Math.log10(1e-7 + q / H); env[f] = f && e - prevE > 0.12 ? e - prevE : 0; prevE = e; }
    const beats = Math.floor((x.length / sr - pre) / per);
    if (beats < 4) return 0;
    const score = (d) => { let s = 0; for (let k = 0; k < beats; k++) { const c = (pre + d + k * per) / 0.005; const i = Math.round(c); let m = 0; for (let j = i - 2; j <= i + 2; j++) if (j >= 0 && j < N) m = Math.max(m, env[j]); s += m * (k % this.beatsPerBar === 0 ? 1.5 : 1); } return s; };
    const all = []; for (let d = -0.25; d <= 0.4001; d += 0.005) all.push([d, score(d)]);
    const s0 = score(0);
    const bs = all.reduce((m, v) => Math.max(m, v[1]), 0);
    // Tu joues sur le « Go » : ta première attaque donne le vrai retard. Parmi les décalages qui posent aussi bien
    // tes attaques sur les temps (un temps d'écart se ressemble quand on joue sur chaque temps), on prend celui-là.
    let first = null;
    { const thr = Math.max(...env) * 0.25; for (let f = Math.round((pre - 0.25) / 0.005); f < N; f++) if (env[f] > thr) { first = f * 0.005 - pre; break; } }
    const good = all.filter((v) => v[1] >= bs * 0.9);
    let best = good.length ? good.reduce((m, v) => (first != null ? (Math.abs(v[0] - first) < Math.abs(m[0] - first) ? v : m) : (Math.abs(v[0]) < Math.abs(m[0]) ? v : m)), good[0])[0] : 0;
    const bsc = score(best);
    const sure = first != null && Math.abs(best - first) < 0.06 && bsc > s0 * 1.08;
    if (!(bsc > s0 * 1.08) || Math.abs(best) < 0.008) best = 0;
    if (best && sure) {
      // appris : les prochaines prises (et les couches) arriveront déjà à l'heure
      this.prefs.latencyMs = Math.round((+this.prefs.latencyMs || 0) + best * 1000);
      this.emit('latency', { ms: this.prefs.latencyMs, by: Math.round(best * 1000) });
    }
    return best;
  }

  /** Enchaîne la lecture sans s'arrêter : l'origine reste le « Go » du décompte. */
  startLoopFromRecording(t, extra = {}) {
    this.stopTicker();
    this.playing = true;
    this.state = 'playing';
    this.addTrack(t, true, extra);
    this.startScheduler();
    this.midiClock?.start(this.origin);
    this.changed();
  }

  /** Prise en « qualité téléphone » (micro Bluetooth) ? Le son s'arrête net vers 8 kHz. */
  checkBand(x, sr) {
    try { if (isNarrowband(x, sr)) this.emit('error', 'Son en qualité téléphone : c’est le micro des écouteurs Bluetooth qui a enregistré. Touche « Micro du téléphone » en haut, ou enlève les écouteurs'); } catch { /* */ }
  }

  hasSound(x) { let p = 0; for (let i = 0; i < x.length; i += 8) p = Math.max(p, Math.abs(x[i])); return p > 0.004; }

  /** Place un enregistrement dans une couche de `mult` tours, calée sur l'origine (les débords s'additionnent). */
  placeLayer(x, from, mult) {
    const sr = this.ctx.sampleRate, len = Math.round(mult * this.L * sr);
    const buf = new Float32Array(len);
    const fade = Math.min(Math.round(0.006 * sr), x.length >> 2);
    const start = Math.round(mod(from - this.origin, mult * this.L) * sr);
    for (let j = 0; j < x.length; j++) {
      let v = x[j];
      if (j < fade) v *= j / fade; else if (j > x.length - fade) v *= (x.length - j) / fade;
      buf[(start + j) % len] += v;
    }
    return this.makeTrack(buf, mult);
  }

  /**
   * Cale une couche sur le temps : cherche le petit décalage (retard du Bluetooth, de la carte son…)
   * qui fait tomber ses attaques sur celles des autres couches et sur les temps.
   * Rend le décalage appliqué (secondes, + = plus tard).
   */
  autoAlign(t, { learn = false, apply = true } = {}) {
    const sr = this.ctx.sampleRate, hop = 0.005, H = Math.round(sr * hop);
    const N = Math.floor(t.data.length / H);
    if (N < 50) return 0;
    const le = onsetEnv(t.data, H, N);
    const ref = new Float32Array(N);
    let nOthers = 0;
    for (const o of this.tracks) {
      if (o === t || o.kind !== 'audio' || o.mute) continue;
      const M = Math.floor(o.data.length / H); if (M < 10) continue;
      const oe = onsetEnv(o.data, H, M);
      let mx = 0; for (const v of oe) mx = Math.max(mx, v);
      if (!mx) continue;
      for (let i = 0; i < N; i++) ref[i] += oe[i % M] / mx;
      nOthers++;
    }
    // les temps comptent aussi (surtout s'il y a la batterie)
    const beatW = this.tracks.some((x) => x.kind === 'drums') ? 0.6 : 0.3;
    const per = this.period / hop;
    for (let k = 0; k * per < N; k++) {
      const c = k * per + 1; // l’énergie monte dans la trame qui suit l’attaque
      for (let d = -6; d <= 6; d++) { const i = Math.round(c) + d; if (i >= 0 && i < N) ref[i] += beatW * Math.exp(-0.5 * ((i - c) / 2.4) ** 2) * (k % this.beatsPerBar === 0 ? 1.3 : 1); }
    }
    if (!nOthers && beatW < 0.5) return 0;
    const lag = this.prefs.layerLag;
    const lo = lag != null ? Math.max(-0.5, lag - 0.08) : -0.45, hi = lag != null ? Math.min(0.15, lag + 0.08) : 0.08;
    const center = lag ?? 0;
    const score = (L) => { let sc = 0; for (let j = 0; j < N; j++) if (le[j]) sc += le[j] * ref[(((j + L) % N) + N) % N]; return sc; };
    const prior = (sec) => 1 - 0.35 * Math.abs(sec - center) / 0.45;
    const all = [];
    for (let L = Math.round(lo / hop); L <= Math.round(hi / hop); L++) all.push([L, score(L) * prior(L * hop)]);
    const s0 = score(0) * prior(0);
    let [best, bestSc] = all.reduce((b, v) => (v[1] > b[1] ? v : b), [0, s0]);
    // sûr de lui ? (aucun autre décalage, à plus de 40 ms, presque aussi bon)
    const second = all.filter(([L]) => Math.abs(L - best) > 8).reduce((m, v) => Math.max(m, v[1]), 0);
    const sure = bestSc > second * 1.15;
    const sec = best * hop;
    // pas sûr (jeu très régulier : un décalage d'une croche colle aussi bien) : on ne touche à rien
    if (!best || Math.abs(sec) < 0.01 || bestSc < s0 * 1.08 || !sure) { this.lastAlign = { sec: 0, sure }; return 0; }
    this.lastAlign = { sec, sure };
    if (apply) this.shiftTrack(t, sec, false);
    if (learn && sure) this.prefs.layerLag = lag == null ? sec : (lag + sec) / 2;
    return sec;
  }

  /**
   * Remettre en rythme (découpe aux attaques, chaque morceau reposé près du temps) : pas d'étirement,
   * donc ni la hauteur ni le timbre ne changent. grid = 4 (noires), 8 (croches) ou 16 ; force 0…1.
   */
  quantizeTrack(t, { grid = 8, force = 0.7 } = {}) {
    if (t.kind !== 'audio') return null;
    const src = t.orig || t.data, sr = this.ctx.sampleRate, n = src.length;
    const step = this.period * (4 / grid);
    // attaques (trames de 5 ms)
    const H = Math.round(sr * 0.005), F = Math.floor(n / H), R = new Float32Array(F);
    for (let f = 0; f < F; f++) { let q = 0; for (let i = f * H; i < (f + 1) * H; i++) q += src[i] * src[i]; R[f] = Math.sqrt(q / H); }
    const sorted = [...R].sort((a, b) => a - b), floor = sorted[Math.floor(F * 0.2)] || 0, top = sorted[Math.floor(F * 0.97)] || 0;
    const thr = Math.max(floor * 4, top * 0.12, 0.003);
    const ons = [];
    for (let f = 4; f < F; f++) {
      const prev = (R[f - 1] + R[f - 2] + R[f - 3] + R[f - 4]) / 4;
      if (R[f] > thr && R[f] > 1.8 * prev && (!ons.length || f - ons[ons.length - 1] > 14)) ons.push(f);
    }
    if (ons.length < 2) return null;
    // position exacte de l'attaque : on recule jusqu'au pied de la montée (au plus 15 ms)
    const pos = ons.map((f) => { let g = f; while (g > 0 && f - g < 3 && R[g - 1] < R[g] && R[g - 1] > floor * 1.5) g--; return g * H; });
    const tgt = pos.map((p) => {
      const tt = p / sr, k = Math.round(tt / step), d = k * step - tt;
      return Math.abs(d) < step * 0.45 ? Math.round((tt + d * force) * sr) : p;
    });
    for (let i = 1; i < tgt.length; i++) if (tgt[i] <= tgt[i - 1] + sr * 0.02) tgt[i] = Math.max(pos[i], tgt[i - 1] + Math.round(sr * 0.02));
    const out = new Float32Array(n);
    const pre = Math.round(sr * 0.004), fade = Math.round(sr * 0.006);
    // avant la 1re attaque : tel quel
    for (let i = 0; i < Math.max(0, Math.min(pos[0], tgt[0]) - pre); i++) out[i] = src[i];
    for (let k = 0; k < pos.length; k++) {
      const s0 = pos[k] - pre, d0 = tgt[k] - pre;
      const sEnd = (k + 1 < pos.length ? pos[k + 1] : n) - pre;                 // fin du morceau d'origine
      const dEnd = (k + 1 < tgt.length ? tgt[k + 1] : n) - pre;                 // place dispo à l'arrivée
      const len = Math.min(sEnd - s0, dEnd - d0);
      for (let i = 0; i < len; i++) {
        const si = s0 + i, di = d0 + i; if (si < 0 || di < 0 || di >= n) continue;
        let g = 1; if (i < fade && k > 0) g = i / fade; const left = len - i; if (left < fade) g = Math.min(g, left / fade);
        out[di] += src[(si + n) % n] * g;
      }
    }
    const errs = (arr) => Math.round(arr.reduce((m, p) => { const tt = p / sr; return m + Math.abs(Math.round(tt / step) * step - tt); }, 0) / arr.length * 1000);
    if (!t.orig) t.orig = src;
    Object.assign(t, { data: out, peaks: peaks(out, 160), ver: Date.now(), qGrid: grid, qForce: Math.round(force * 100) });
    if (this.playing) this.startSource(t);
    this.changed();
    return { total: pos.length, moved: tgt.filter((p, i) => p !== pos[i]).length, before: errs(pos), after: errs(tgt) };
  }

  unquantizeTrack(t) {
    if (!t.orig) return;
    Object.assign(t, { data: t.orig, peaks: peaks(t.orig, 160), ver: Date.now() });
    delete t.orig; delete t.qGrid; delete t.qForce;
    if (this.playing) this.startSource(t);
    this.changed();
  }

  /** Décale une couche (secondes, + = plus tard) : la boucle tourne, rien n'est perdu. */
  shiftTrack(t, sec, live = true) {
    if (t.kind !== 'audio' || !sec) return;
    const n = Math.round(sec * this.ctx.sampleRate);
    t.shift = (t.shift || 0) + n / this.ctx.sampleRate;
    const data = rotate(t.data, n);
    if (live && this.tracks.includes(t)) {
      Object.assign(t, { data, peaks: peaks(data, 160), ver: Date.now() });
      if (this.playing) this.startSource(t);
      this.changed();
    } else Object.assign(t, { data, peaks: peaks(data, 160), ver: Date.now() });
  }

  makeTrack(data, mult, opts = {}) {
    const n = this.tracks.filter((t) => t.kind === 'audio').length;
    // volume confortable d'office : une prise arrivée très fort (carte son au maximum) ne doit pas défoncer les oreilles
    if (opts.gain == null && !opts.restored) {
      let q = 0, hot = 0; const st = Math.max(1, Math.floor(data.length / 200000));
      let m = 0; for (let i = 0; i < data.length; i += st) { const v = data[i]; q += v * v; m++; if (Math.abs(v) >= 0.98) hot++; }
      const rms = Math.sqrt(q / Math.max(1, m));
      opts.gain = rms > 0.12 ? Math.max(0.25, Math.min(0.9, 0.9 * 0.12 / rms)) : 0.9;
      if (hot / Math.max(1, m) > 0.001) this.emit('error', 'Le son arrive saturé de la carte son : baisse son volume de sortie vers la tablette (R20 : « Output level ») ou le gain de l’entrée');
    }
    return {
      id: uid(), kind: 'audio', data, mult, name: opts.name || `Couche ${n + 1}`, input: opts.input ?? this.input?.label ?? '',
      color: opts.color || COLORS[(n) % COLORS.length], gain: opts.gain ?? 0.9, pan: opts.pan ?? 0, mute: !!opts.mute, solo: !!opts.solo,
      peaks: peaks(data, 160),
    };
  }

  async finishFirst(rec, to) {
    this.state = 'analyzing'; this.changed();
    const x = this.render(rec.chunks, rec.from, to);
    const sr = this.ctx.sampleRate;
    const a = await analyzeFirstLoop(x, sr, { beatsPerBar: this.beatsPerBar });
    if (a.error) { this.hqTake(); this.state = 'idle'; this.emit('error', a.error); this.changed(); return; }
    this.checkBand(x, sr);
    this.first = { x, sr, a, start: a.start, base: a.start };
    this.bpm = a.bpm; this.bars = a.bars; this.chords = a.chords; this.key = a.key;
    this.suggest = { ...suggestStyle({ bpm: a.bpm, beatsPerBar: this.beatsPerBar, density: a.density }), twice: a.twice };
    this.useCycle(a);
    this.L = this.bars * this.barDur;
    const t = this.cutFirst();
    // la boucle repart tout de suite, sans silence : son tour 1 a commencé à ta première note,
    // donc le tour 2 commence là où tu as fini (on ne perd que le temps du calcul)
    this.origin = rec.from + a.start;
    this.startLoopFromRecording(t, { first: true });
    this.emit('analyzed', a);
    this.upgrade(t, rec, to, 'first');
  }

  /** Suite jouée plusieurs fois : on garde un tour joué « en route » (transition naturelle au raccord). */
  useCycle(a) {
    const c = a.cycle;
    if (!c || this.prefs.keepLater === false) return;
    this.bars = c.bars; this.chords = c.chords;
    this.first.start = this.first.base = c.start;
    this.first.cycle = true;
    this.suggest.twice = false;
  }

  /** « Garder toute la prise » : annule le choix d'un tour répété (si le Looper a cru voir une répétition). */
  async keepWhole() {
    const f = this.first?.a?.full;
    const t = this.tracks.find((x) => x.first);
    if (!f || !t) return;
    this.bpm = f.bpm || this.bpm; this.bars = f.bars; this.chords = f.chords;
    this.first.start = this.first.base = f.start;
    this.first.cycle = false;
    this.L = this.bars * this.barDur;
    const nt = this.cutFirst();
    Object.assign(t, { data: nt.data, peaks: nt.peaks, mult: 1, ver: Date.now() });
    if (this.playing) this.play();
    this.changed();
  }

  /** Découpe la première boucle : début à ta première note, fin sur la barre de mesure, résonance fondue au début. */
  cutFirst() {
    const { x, sr, start } = this.first;
    const n = Math.round(this.L * sr), s0 = Math.max(0, Math.round(start * sr));
    const buf = new Float32Array(n);
    for (let j = 0; j < n && s0 + j < x.length; j++) buf[j] = x[s0 + j];
    // tour pris au milieu : son début contient déjà la résonance du tour d'avant, pas besoin d'y ajouter la fin
    // fin sur la reprise (« toum… toum ») : ce qui suit est le tour suivant, déjà au début de la boucle → rien à recoller
    let tail = this.first.cycle || this.first.a?.endOnRepeat ? 0 : Math.min(Math.round(1.5 * sr), Math.max(0, x.length - (s0 + n)));
    // seulement la résonance : on s'arrête à la prochaine attaque (tu rejouais / chantais encore), et si le son
    // ne décroît pas (voix tenue), on n'en garde qu'un tout petit bout, sinon on entend un morceau de phrase collé au début
    if (tail) {
      const H = Math.round(0.01 * sr), e = [];
      for (let k = 0; k + H <= tail; k += H) { let q = 0; for (let i = 0; i < H; i++) { const v = x[s0 + n + k + i]; q += v * v; } e.push(Math.sqrt(q / H)); }
      let endBefore = 0; { let q = 0, c = 0; for (let i = Math.max(0, n - Math.round(0.05 * sr)); i < n && s0 + i < x.length; i++) { q += x[s0 + i] ** 2; c++; } endBefore = c ? Math.sqrt(q / c) : 0; }
      for (let f = 3; f < e.length; f++) { const b = (e[f - 1] + e[f - 2] + e[f - 3]) / 3; if (e[f] > 1.8 * b && e[f] > 0.02) { tail = Math.min(tail, f * H); break; } }
      const later = e.slice(30, 50); const avgLater = later.length ? later.reduce((p, q) => p + q, 0) / later.length : 0;
      if (endBefore > 0 && avgLater > 0.5 * endBefore) tail = Math.min(tail, Math.round(0.4 * sr));
    }
    for (let k = 0; k < tail; k++) buf[k % n] += x[s0 + n + k] * (1 - k / tail);
    const f = Math.min(Math.round(0.002 * sr), n); for (let j = 0; j < f; j++) buf[j] *= j / f;
    return this.makeTrack(buf, 1, { name: 'Couche 1' });
  }

  /** Réglage de la première boucle à la main : mesures, tempo, début. */
  async adjustFirst({ bars, bpm, shift = 0 } = {}) {
    if (!this.first) return;
    const t = this.tracks.find((x) => x.first);
    if (!t) return;
    if (bpm) this.bpm = bpm;
    if (bars) this.bars = Math.max(1, Math.min(32, bars));
    if (shift) this.first.start = Math.max(0, this.first.start + shift);
    this.L = this.bars * this.barDur;
    const nt = this.cutFirst();
    Object.assign(t, { data: nt.data, peaks: nt.peaks, mult: 1, ver: Date.now() });
    delete t.orig; delete t.qGrid; delete t.qForce; // tour recoupé : la remise en rythme est à refaire
    // les autres couches gardent leur durée en tours
    const { chords, key } = await chordsOfLoop(t.data, this.ctx.sampleRate, this.bpm, this.beatsPerBar, this.bars);
    this.chords = chords; this.key = key;
    if (this.playing) this.play();
    this.changed();
  }

  async analyzeChords(t) {
    const { chords, key } = await chordsOfLoop(t.data, this.ctx.sampleRate, this.bpm, this.beatsPerBar, this.bars);
    this.chords = chords; this.key = key;
    this.suggest = suggestStyle({ bpm: this.bpm, beatsPerBar: this.beatsPerBar });
  }

  // ── pistes
  addTrack(t, record = true, extra = {}) {
    Object.assign(t, extra);
    this.tracks.push(t);
    if (record) { this.undoStack.push({ type: 'add', track: t }); this.redoStack = []; }
    if (this.playing) this.startSource(t);
    this.mixUpdate();
    this.changed();
  }

  removeTrack(t, record = true) {
    const i = this.tracks.indexOf(t);
    if (i < 0) return;
    this.stopSource(t);
    this.tracks.splice(i, 1);
    if (record) { this.undoStack.push({ type: 'remove', track: t, index: i }); this.redoStack = []; }
    if (!this.tracks.some((x) => x.kind === 'audio') && !this.recording) this.resetLoop();
    this.mixUpdate();
    this.changed();
  }

  clearAll() {
    if (!this.tracks.length) return;
    this.undoStack.push({ type: 'clear', tracks: [...this.tracks], loop: this.loopState() }); this.redoStack = [];
    this.stop();
    this.tracks.forEach((t) => this.stopSource(t));
    this.tracks = [];
    this.resetLoop();
    this.changed();
  }

  loopState() { return { L: this.L, bpm: this.bpm, bars: this.bars, beatsPerBar: this.beatsPerBar, chords: this.chords, key: this.key, first: this.first, suggest: this.suggest }; }
  resetLoop() { this.stop(); this.L = 0; this.first = null; this.chords = []; this.key = null; this.state = 'idle'; }

  undo() {
    if (this.recording) { this.cancelRecording(); return; }
    const a = this.undoStack.pop();
    if (!a) return;
    if (a.type === 'add') { const keep = this.loopState(); this.removeTrack(a.track, false); a.loop = keep; }
    else if (a.type === 'remove') this.insertBack(a.track, a.index);
    else if (a.type === 'clear') { Object.assign(this, a.loop); a.tracks.forEach((t) => this.tracks.push(t)); this.state = 'stopped'; this.mixUpdate(); this.changed(); }
    else if (a.type === 'prop') { a.track[a.key] = a.before; this.mixUpdate(); this.changed(); }
    this.redoStack.push(a);
    this.changed();
  }

  redo() {
    const a = this.redoStack.pop();
    if (!a) return;
    if (a.type === 'add') { if (!this.hasLoop && a.loop) Object.assign(this, a.loop); this.state = this.playing ? 'playing' : 'stopped'; this.addTrack(a.track, false); }
    else if (a.type === 'remove') this.removeTrack(a.track, false);
    else if (a.type === 'clear') { this.stop(); this.tracks.forEach((t) => this.stopSource(t)); this.tracks = []; this.resetLoop(); }
    else if (a.type === 'prop') { a.track[a.key] = a.after; this.mixUpdate(); }
    this.undoStack.push(a);
    this.changed();
  }

  insertBack(t, index) { this.tracks.splice(Math.min(index, this.tracks.length), 0, t); if (this.playing) this.startSource(t); this.mixUpdate(); this.changed(); }

  /** Change un son ou un kit : charge les vrais sons avant de basculer. */
  async setSound(t, key, value) {
    this.emit('loading', t.kind);
    await sharedBank().load(value).catch(() => null);
    this.emit('loaded', t.kind);
    this.setProp(t, key, value, true);
  }

  setProp(t, key, value, record = false) {
    const before = t[key];
    t[key] = value;
    if (record && before !== value) { this.undoStack.push({ type: 'prop', track: t, key, before, after: value }); this.redoStack = []; }
    this.mixUpdate();
    this.saveSoon();
  }

  /** Volumes réels : solo, mute. */
  mixUpdate() {
    const anySolo = this.tracks.some((t) => t.solo);
    for (const t of this.tracks) {
      if (!t.nodes) this.ensureNodes(t);
      const on = !t.mute && (!anySolo || t.solo);
      t.nodes.g.gain.setTargetAtTime(on ? t.gain : 0, this.ctx.currentTime, 0.015);
      t.nodes.p.pan.setTargetAtTime(t.pan, this.ctx.currentTime, 0.015);
    }
  }

  ensureNodes(t) {
    const c = this.ctx;
    const g = c.createGain(), p = c.createStereoPanner();
    g.gain.value = 0;
    trackChain(c, t, g, p, this.master, this.acc);
    t.nodes = { g, p };
  }

  // ── lecture
  play() {
    if (!this.hasLoop) return;
    this.stopSources();
    this.origin = this.ctx.currentTime + 0.06;
    for (const t of this.tracks) if (t.kind === 'audio') this.startSource(t);
    this.playing = true;
    if (this.state !== 'analyzing') this.state = 'playing';
    this.startScheduler();
    this.midiClock?.start(this.origin);
    this.changed();
  }

  stop() {
    this.playing = false;
    this.stopSources();
    clearTimeout(this._sched); this._sched = null;
    this.midiClock?.stop();
    if (this.hasLoop && this.state !== 'analyzing') this.state = 'stopped';
    this.changed();
  }

  toggle() { if (this.playing) { if (this.recording) this.stopRecording(); this.stop(); } else this.play(); }

  startSource(t) {
    if (t.kind !== 'audio') return;
    this.stopSource(t);
    if (!t.nodes) this.ensureNodes(t);
    const c = this.ctx, sr = c.sampleRate;
    const b = c.createBuffer(1, t.data.length, sr);
    b.copyToChannel(t.data, 0);
    const s = c.createBufferSource();
    s.buffer = b; s.loop = true;
    s.connect(t.nodes.g);
    const when = Math.max(c.currentTime + 0.01, this.origin);
    s.start(when, mod(when - this.origin, b.duration));
    t.src = s;
  }
  stopSource(t) { if (t.src) { try { t.src.stop(); } catch { /* */ } t.src.disconnect(); t.src = null; } }
  stopSources() { for (const t of this.tracks) this.stopSource(t); }

  // ── accompagnement intelligent + métronome (programmés à l'avance, calés sur l'origine)
  startScheduler() {
    clearTimeout(this._sched);
    this._next = Math.max(0, Math.floor((this.ctx.currentTime - this.origin) / (this.period / 4)));
    const step = () => {
      if (!this.playing) return;
      const horizon = this.ctx.currentTime + 0.3;
      const q = this.period / 4;
      while (this.origin + this._next * q < horizon) {
        const t = this.origin + this._next * q;
        if (t >= this.ctx.currentTime - 0.005) this.scheduleStep(this.ctx, this._next, t, null);
        this._next++;
      }
      this._sched = setTimeout(step, 40);
    };
    step();
  }

  /** Un pas de double-croche : métronome, batterie, basse, nappe. */
  scheduleStep(c, n, t, outs) {
    const bpb = this.beatsPerBar, beatsInLoop = this.bars * bpb;
    const q = n % 4, beatAbs = Math.floor(n / 4), beat = mod(beatAbs, beatsInLoop);
    const bar = Math.floor(beat / bpb), inBar = beat % bpb, pos = inBar + q / 4;
    const live = !outs;
    const metroOn = live && (this.prefs.metro || (this.recording && this.prefs.metroRec && this.tracks.every((x) => x.kind !== 'drums')));
    if (metroOn && q === 0) this.click(t, inBar === 0);
    const chordsBar = this.chords[bar] || [null];
    const chord = chordsBar.length > 1 && inBar >= bpb / 2 ? chordsBar[1] : chordsBar[0] || this.lastChord(bar);
    for (const tr of this.tracks) {
      if (tr.kind === 'audio') continue;
      const out = outs ? outs.get(tr) : (tr.nodes || this.ensureNodes(tr) || tr.nodes).g;
      if (!out) continue;
      if (tr.kind === 'drums') {
        let pat = DRUMS[tr.style] || DRUMS.pop;
        if (bpb === 3 && tr.style !== 'waltz') pat = DRUMS.waltz;
        const isFillBar = this.prefs.fills && bar === this.bars - 1 && this.bars > 1 && bpb === 4;
        for (const [p, kind] of pat) {
          if (Math.abs(p - pos) > 0.01 && !(p > pos && p < pos + 0.25 - 0.01)) continue;
          if (isFillBar && p >= 2 && kind !== 'hat' && kind !== 'open') continue;
          this.drum(c, out, kind, t + (p - pos) * this.period, tr.kit);
        }
        if (isFillBar) for (const [p, kind] of FILL) if (p >= pos - 0.01 && p < pos + 0.24) this.drum(c, out, kind, t + (p - pos) * this.period, tr.kit, 0.45 + (p - 2) * 0.12);
        if (bar === 0 && pos === 0 && beatAbs >= beatsInLoop) this.drum(c, out, 'open', t, tr.kit, 0.5); // petite cymbale au retour du tour
      } else if (tr.kind === 'bass' && chord) {
        const ch = parseChord(chord); if (!ch) continue;
        const root = 28 + mod((ch.bass ?? ch.root) - 4, 12); // de Mi1 (28) à Ré#2 (39)
        const fifth = root + 7, third = root + (ch.intervals.includes(3) ? 3 : 4);
        const st = tr.style || 'roots';
        let note = null, dur = this.period * 0.9;
        if (st === 'roots') { if (q === 0 && inBar === 0) { note = root; dur = this.period * (bpb === 3 ? 2.8 : 1.8); } else if (q === 0 && inBar === 2 && bpb === 4) note = fifth - 12 >= 28 ? fifth - 12 : fifth; }
        else if (st === 'eighths') { if (q % 2 === 0) { note = root; dur = this.period * 0.45; } }
        else if (st === 'octaves') { if (q % 2 === 0) { note = q === 2 ? root + 12 : root; dur = this.period * 0.4; } }
        else if (st === 'walk') { if (q === 0) { const seq = [root, third, fifth, root + 12 - 1]; const nx = this.nextRoot(bar, inBar); note = inBar === bpb - 1 && nx != null ? nx - 1 : seq[inBar % 4]; } }
        if (note != null) this.note(c, out, tr.sound || 'ebass', note, t, dur, 0.75);
      } else if (tr.kind === 'pad' && chord && q === 0 && (inBar === 0 || (chordsBar.length > 1 && inBar === bpb / 2))) {
        const ch = parseChord(chord); if (!ch) continue;
        const notes = [];
        for (const iv of ch.intervals) { let m = 60 + ch.root + iv; while (m > 72) m -= 12; while (m < 55) m += 12; notes.push(m); }
        const len = chordsBar.length > 1 ? this.period * bpb / 2 : this.barDur;
        notes.forEach((m) => this.note(c, out, tr.sound || 'strings', m, t, len * 0.98, 0.42));
      }
    }
  }

  lastChord(bar) { for (let b = bar; b >= 0; b--) { const x = this.chords[b]; if (x) { const v = x[x.length - 1]; if (v) return v; } } return null; }
  nextRoot(bar) { const nx = this.chords[(bar + 1) % this.bars]?.[0]; const ch = nx && parseChord(nx); return ch ? 28 + mod((ch.bass ?? ch.root) - 4, 12) : null; }

  drum(c, out, kind, t, kit = 'drums', vel) {
    const k = sharedBank().get(kit) || sharedBank().get('drums');
    if (k?.zones.length) { k.noteOn(c, out, DRUM_NOTE[kind], Math.min(1, vel ?? DRUM_VEL[kind]), t); return; }
    // secours synthétique (banque pas encore chargée)
    const o = c.createOscillator(), g = c.createGain();
    if (kind === 'kick') { o.frequency.setValueAtTime(110, t); o.frequency.exponentialRampToValueAtTime(45, t + 0.12); }
    else { o.type = 'square'; o.frequency.value = kind === 'snare' ? 220 : 4000; }
    const v = (vel ?? DRUM_VEL[kind]) * (kind === 'kick' ? 0.9 : 0.12);
    g.gain.setValueAtTime(v, t); g.gain.exponentialRampToValueAtTime(0.0001, t + (kind === 'kick' ? 0.25 : 0.06));
    o.connect(g).connect(out); o.start(t); o.stop(t + 0.3);
  }

  note(c, out, bank, midi, t, dur, vel) {
    const inst = sharedBank().get(bank);
    if (inst?.zones.length) { const v = inst.noteOn(c, out, midi, vel, t); if (v) inst.noteOff(c, v, t + dur, out); return; }
    const o = c.createOscillator(), g = c.createGain();
    o.type = bank === 'ebass' ? 'triangle' : 'sawtooth'; o.frequency.value = 440 * 2 ** ((midi - 69) / 12);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vel * 0.15, t + 0.05); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(out); o.start(t); o.stop(t + dur + 0.05);
  }

  click(t, accent, countIn = false) {
    // premier temps de la mesure marqué (son plus aigu) ou tous les temps pareils (réglage du Looper)
    if (this.prefs.metroAccent === false) accent = false;
    const c = this.ctx, o = c.createOscillator(), g = c.createGain();
    o.frequency.value = accent ? 1760 : 1175;
    g.gain.setValueAtTime(countIn ? 0.6 : 0.45, t); g.gain.exponentialRampToValueAtTime(0.0001, t + 0.05);
    o.connect(g).connect(this.clickBus); o.start(t); o.stop(t + 0.06);
  }

  async loadBanks(extra) {
    const want = new Set(['drums']);
    if (extra) { if (extra.kind === 'drums') want.add(extra.kit || 'drums'); if (extra.kind === 'bass') want.add(extra.sound || 'ebass'); if (extra.kind === 'pad') want.add(extra.sound || 'strings'); }
    for (const t of this.tracks) { if (t.kind === 'drums') want.add(t.kit || 'drums'); if (t.kind === 'bass') want.add(t.sound || 'ebass'); if (t.kind === 'pad') want.add(t.sound || 'strings'); }
    await Promise.all([...want].map((n) => sharedBank().load(n).catch(() => null)));
  }

  /** Ajoute une piste d'accompagnement (batterie, basse, nappe). */
  async addSmart(kind) {
    const names = { drums: 'Batterie', bass: 'Basse', pad: 'Nappe' };
    const t = {
      id: uid(), kind, name: names[kind], color: { drums: '#8a8f98', bass: '#7c6cff', pad: '#3fbf6a' }[kind],
      gain: kind === 'drums' ? 0.7 : kind === 'bass' ? 0.7 : 0.32, pan: 0, mute: false, solo: false,
      style: kind === 'drums' ? this.suggest?.drums || 'pop' : kind === 'bass' ? this.suggest?.bass || 'roots' : undefined,
      kit: kind === 'drums' ? this.prefs.kit : undefined,
      sound: kind === 'bass' ? 'ebass' : kind === 'pad' ? 'strings' : undefined,
    };
    this.emit('loading', kind);
    await this.loadBanks(t);
    this.emit('loaded', kind);
    this.addTrack(t, true);
    return t;
  }

  // ── export : couches en WAV 24 bits + mix complet (accompagnement compris)
  async exportFiles(cycles = 2) {
    const { encodeWav } = await import('../wav.js');
    const sr = this.ctx.sampleRate;
    const files = [];
    const safe = (s) => s.replace(/[\\/:*?"<>|]+/g, '-').trim() || 'piste';
    for (const [i, t] of this.tracks.entries()) if (t.kind === 'audio') files.push({ name: `${String(i + 1).padStart(2, '0')} ${safe(t.name)}.wav`, blob: encodeWav([t.data], sr, 24) });
    const mix = await this.renderMix(cycles);
    files.push({ name: `Mix (${cycles} tours).wav`, blob: encodeWav([mix.getChannelData(0), mix.getChannelData(1)], sr, 24) });
    return files;
  }

  async renderMix(cycles = 2) {
    await this.loadBanks();
    const sr = this.ctx.sampleRate, n = Math.ceil((cycles * this.L + 1.5) * sr);
    const oc = new OfflineAudioContext(2, n, sr);
    const { master, acc } = mixBus(oc);
    const anySolo = this.tracks.some((t) => t.solo);
    const outs = new Map();
    for (const t of this.tracks) {
      const g = oc.createGain(), p = oc.createStereoPanner();
      g.gain.value = !t.mute && (!anySolo || t.solo) ? t.gain : 0; p.pan.value = t.pan;
      trackChain(oc, t, g, p, master, acc);
      outs.set(t, g);
      if (t.kind === 'audio') {
        const b = oc.createBuffer(1, t.data.length, sr); b.copyToChannel(t.data, 0);
        const s = oc.createBufferSource(); s.buffer = b; s.loop = true; s.connect(g); s.start(0); s.stop(cycles * this.L);
      }
    }
    const steps = Math.round((cycles * this.L) / (this.period / 4));
    for (let k = 0; k < steps; k++) this.scheduleStep(oc, k, k * (this.period / 4), outs);
    return oc.startRendering();
  }

  // ── sessions (gardées sur l'appareil)
  saveSoon() { clearTimeout(this._saveT); this._saveT = setTimeout(() => this.save().catch((e) => console.warn('[looper] save', e)), 1200); }

  async save() {
    if (!this.tracks.length) return;
    const list = (await db.get('looper-sessions', [])) || [];
    const old = list.find((s) => s.id === this.session.id);
    const tracks = [];
    for (const t of this.tracks) {
      const o = { hq: !!t.hq, id: t.id, kind: t.kind, name: t.name, color: t.color, gain: t.gain, pan: t.pan, mute: t.mute, solo: t.solo, shift: t.shift || 0, style: t.style, sound: t.sound, kit: t.kit, mult: t.mult, input: t.input, first: !!t.first };
      if (t.kind === 'audio') {
        const prev = old?.tracks.find((x) => x.id === t.id && x.blobId && x.len === t.data.length && x.ver === t.ver);
        o.blobId = prev ? prev.blobId : await db.putBlob(new Blob([t.data.buffer.slice(0)]));
        o.len = t.data.length; o.ver = t.ver;
      }
      tracks.push(o);
    }
    // blobs devenus inutiles
    if (old) for (const x of old.tracks) if (x.blobId && !tracks.some((y) => y.blobId === x.blobId)) db.deleteBlob(x.blobId).catch(() => {});
    const meta = { ...this.session, updatedAt: Date.now(), sr: this.ctx.sampleRate, bpm: this.bpm, beatsPerBar: this.beatsPerBar, bars: this.bars, L: this.L, chords: this.chords, key: this.key, tracks };
    const i = list.findIndex((s) => s.id === meta.id);
    if (i >= 0) list[i] = meta; else list.unshift(meta);
    await db.set('looper-sessions', list);
    this.emit('saved');
  }

  async load(id) {
    await this.init();
    const list = (await db.get('looper-sessions', [])) || [];
    const m = list.find((s) => s.id === id);
    if (!m) return false;
    this.stop(); this.tracks.forEach((t) => this.stopSource(t));
    this.tracks = []; this.undoStack = []; this.redoStack = [];
    Object.assign(this, { bpm: m.bpm, beatsPerBar: m.beatsPerBar, bars: m.bars, L: m.L, chords: m.chords || [], key: m.key, first: null });
    this.session = { id: m.id, name: m.name, createdAt: m.createdAt };
    const sr = this.ctx.sampleRate;
    for (const o of m.tracks) {
      const t = { ...o };
      if (o.kind === 'audio') {
        const b = await db.getBlob(o.blobId);
        if (!b) continue;
        let data = new Float32Array(await b.arrayBuffer());
        if (m.sr && m.sr !== sr) { const { resample } = await import('./analysis.js'); data = Float32Array.from(await resample(data, m.sr, sr)); }
        t.data = data; t.peaks = peaks(data, 160);
      }
      this.tracks.push(t);
    }
    this.state = this.hasLoop ? 'stopped' : 'idle';
    await this.loadBanks();
    this.mixUpdate();
    this.emit('change');
    return true;
  }

  newSession() {
    this.stop(); this.tracks.forEach((t) => this.stopSource(t));
    this.tracks = []; this.undoStack = []; this.redoStack = [];
    this.resetLoop();
    this.session = { id: uid(), name: 'Session du ' + new Date().toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' }) + ' · ' + new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }), createdAt: Date.now() };
    this.changed();
  }

  async dispose() {
    this.stopTicker();
    this.stop();
    await this.closeInput();
    clearTimeout(this._saveT);
    if (this.tracks.length) await this.save().catch(() => {});
    try { await this.ctx?.close(); } catch { /* */ }
    this.ctx = null;
  }
}

/** Crêtes pour dessiner la forme d'onde. */
export function peaks(data, n) {
  const out = new Float32Array(n), step = data.length / n;
  for (let i = 0; i < n; i++) { let m = 0; const a = Math.floor(i * step), b = Math.floor((i + 1) * step); for (let j = a; j < b; j += 4) m = Math.max(m, Math.abs(data[j])); out[i] = m; }
  let mx = 0; for (const v of out) mx = Math.max(mx, v);
  if (mx > 0) for (let i = 0; i < n; i++) out[i] /= mx;
  return out;
}

/** Calibrage : clics, tu joues dessus, la médiane des écarts donne la latence à compenser (ms). */
export async function measureLatency(engine, { clicks = 8, bpm = 90 } = {}) {
  const c = engine.ctx; await engine.resume();
  const { onsets } = await import('./analysis.js');
  const period = 60 / bpm, t0 = c.currentTime + 0.6 + period * 2;
  for (let i = -2; i < clicks; i++) engine.click(t0 + i * period, i < 0);
  const saved = engine.prefs.latencyMs; engine.prefs.latencyMs = 0;
  engine.recording = { kind: 'calib', from: t0 - period, chunks: [] };
  await new Promise((r) => setTimeout(r, (t0 - c.currentTime + clicks * period + 0.4) * 1000));
  const rec = engine.recording; engine.recording = null; engine.prefs.latencyMs = saved;
  const x = engine.render(rec.chunks, rec.from, t0 + clicks * period + 0.2);
  const on = onsets(x, c.sampleRate).map((t) => t + rec.from);
  const diffs = [];
  for (let i = 0; i < clicks; i++) { const ct = t0 + i * period; const best = on.reduce((b, t) => (Math.abs(t - ct) < Math.abs(b - ct) ? t : b), Infinity); if (Math.abs(best - ct) < period / 2) diffs.push(best - ct); }
  if (diffs.length < clicks / 2) return null;
  diffs.sort((a, b) => a - b);
  return Math.round(diffs[diffs.length >> 1] * 1000);
}

/** Volume du micro : multiplie, avec une saturation douce au lieu d'un écrêtage dur. */
function boost(x, g) {
  g = +g || 1;
  if (g === 1) return x;
  const out = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) {
    const v = x[i] * g, a = Math.abs(v);
    out[i] = a < 0.8 ? v : Math.sign(v) * (0.8 + 0.2 * Math.tanh((a - 0.8) / 0.2));
  }
  return out;
}

/** Fait tourner un tampon de boucle de n échantillons (+ = plus tard). */
function rotate(x, n) {
  const len = x.length; if (!len) return x;
  n = ((n % len) + len) % len; if (!n) return x;
  const out = new Float32Array(len);
  out.set(x.subarray(len - n), 0); out.set(x.subarray(0, len - n), n);
  return out;
}

/** Attaques d'un signal : montée d'énergie (log) par trames de `H` échantillons. */
function onsetEnv(x, H, N) {
  const e = new Float32Array(N), out = new Float32Array(N);
  for (let f = 0; f < N; f++) { let s = 0; const a = f * H; for (let i = a; i < a + H; i++) s += x[i] * x[i]; e[f] = Math.log10(1e-7 + s / H); }
  let mx = -99; for (const v of e) mx = Math.max(mx, v);
  for (let f = 0; f < N; f++) {
    const p = e[(f - 1 + N) % N], d = e[f] - p;
    out[f] = d > 0.15 && e[f] > mx - 3 ? d : 0; // ignore le souffle très faible
  }
  return out;
}

/**
 * Mélange : les couches (ta guitare) vont droit au limiteur final ; l'accompagnement passe par son propre bus,
 * un peu plus bas, pour ne pas faire « pomper » le limiteur et écraser la guitare.
 */
function mixBus(c) {
  const master = c.createGain(); master.gain.value = 0.9;
  // limiteur seulement pour les pointes (avant : il compressait tout dès que la batterie entrait)
  const lim = c.createDynamicsCompressor();
  lim.threshold.value = -1.5; lim.knee.value = 0; lim.ratio.value = 20; lim.attack.value = 0.001; lim.release.value = 0.08;
  master.connect(lim).connect(c.destination);
  const acc = c.createGain(); acc.gain.value = 0.8;
  acc.connect(master);
  return { master, acc };
}

/** Branche une piste. La nappe laisse de la place aux médiums de la guitare (creux vers 800 Hz, aigus adoucis). */
function trackChain(c, t, g, p, master, acc) {
  if (t.kind === 'audio') { g.connect(p).connect(master); return; }
  if (t.kind === 'pad') {
    const dip = c.createBiquadFilter(); dip.type = 'peaking'; dip.frequency.value = 800; dip.Q.value = 0.9; dip.gain.value = -4;
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 3500; lp.Q.value = 0.5;
    g.connect(dip).connect(lp).connect(p).connect(acc);
    return;
  }
  g.connect(p).connect(acc);
}

/** FFT radix 2 en place (re, im). */
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) { let b = n >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b; if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; } }
  for (let len = 2; len <= n; len <<= 1) {
    const a = (-2 * Math.PI) / len, wr = Math.cos(a), wi = Math.sin(a);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const ur = re[i + k], ui = im[i + k], vr = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci, vi = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr;
        re[i + k] = ur + vr; im[i + k] = ui + vi; re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
}

/** Le son a-t-il une « falaise » vers 8 kHz (micro Bluetooth en mode appel, 16 kHz) ? */
export function isNarrowband(x, sr) {
  if (sr < 32000) return true;
  const N = 4096, hop = N, frames = [];
  for (let o = 0; o + N <= x.length; o += hop) { let e = 0; for (let i = o; i < o + N; i += 4) e += x[i] * x[i]; frames.push([e, o]); }
  frames.sort((a, b) => b[0] - a[0]);
  const top = frames.slice(0, 12).filter((f) => f[0] > 1e-4);
  if (top.length < 3) return false;
  const bin = sr / N, band = (lo, hi) => [Math.round(lo / bin), Math.round(hi / bin)];
  const [a0, a1] = band(5500, 7300), [b0, b1] = band(8700, 11000);
  // rapport par trame, puis la médiane (un clic isolé ne fausse pas tout)
  const ratios = [];
  for (const [, o] of top) {
    const re = new Float64Array(N), im = new Float64Array(N);
    for (let i = 0; i < N; i++) re[i] = x[o + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
    fft(re, im);
    let below = 0, above = 0;
    for (let k = a0; k < a1; k++) below += re[k] * re[k] + im[k] * im[k];
    for (let k = b0; k < b1; k++) above += re[k] * re[k] + im[k] * im[k];
    below /= (a1 - a0); above /= (b1 - b0);
    if (below > 0) ratios.push(above / below);
  }
  if (ratios.length < 3) return false;
  ratios.sort((a, b) => a - b);
  // micro Bluetooth : ~1/10 000 au-dessus de 8,7 kHz ; une vraie guitare, même douce : bien plus que 1/1 000
  return ratios[ratios.length >> 1] < 1 / 1000;
}

/**
 * Coupe-bas (70 Hz, 12 dB/octave) sur ce que tu enregistres : enlève les « pops » (souffle, « p » dans le micro),
 * les chocs et le grondement, qui montent au maximum et saturent. L'enregistreur de la tablette et la R20 le font aussi.
 * `st` garde l'état du filtre d'un morceau de son au suivant.
 */
function lowCut(x, sr, st) {
  if (st.sr !== sr) { const w = (2 * Math.PI * 70) / sr, q = Math.SQRT1_2, al = Math.sin(w) / (2 * q), c = Math.cos(w), a0 = 1 + al;
    Object.assign(st, { sr, b0: (1 + c) / 2 / a0, b1: -(1 + c) / a0, b2: (1 + c) / 2 / a0, a1: (-2 * c) / a0, a2: (1 - al) / a0, x1: 0, x2: 0, y1: 0, y2: 0 }); }
  const out = new Float32Array(x.length);
  let { x1, x2, y1, y2 } = st; const { b0, b1, b2, a1, a2 } = st;
  for (let i = 0; i < x.length; i++) { const v = x[i]; const y = b0 * v + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2; x2 = x1; x1 = v; y2 = y1; y1 = y; out[i] = y; }
  Object.assign(st, { x1, x2, y1, y2 });
  return out;
}

/** Décalage (s) de b par rapport à a d'après l'énergie (trames de 5 ms) : b est en retard de `lag` ; score = ressemblance 0…1. */
function envLag(a, b, sr, maxSec) {
  const H = Math.round(sr * 0.005);
  const env = (x) => { const n = Math.floor(x.length / H), e = new Float32Array(n); for (let f = 0; f < n; f++) { let q = 0; for (let i = f * H; i < (f + 1) * H; i++) q += x[i] * x[i]; e[f] = Math.sqrt(q / H); } return e; };
  const ea = env(a), eb = env(b), M = Math.round(maxSec / 0.005);
  let best = -1, bl = 0;
  const n = Math.min(ea.length, eb.length);
  for (let L = -M; L <= M; L++) {
    let s = 0, na = 0, nb = 0;
    for (let i = Math.max(0, -L); i < n && i + L < n; i++) { const u = ea[i], v = eb[i + L]; s += u * v; na += u * u; nb += v * v; }
    const sc = na && nb ? s / Math.sqrt(na * nb) : 0;
    if (sc > best) { best = sc; bl = L; }
  }
  return { lag: bl * 0.005, score: best };
}
