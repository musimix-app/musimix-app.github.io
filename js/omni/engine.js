// MusiMix — moteur de la « Harpe à accords » (inspirée de l'Omnichord OM-108 / OM-84).
// • Strumplate : 4 octaves des notes de l'accord (fenêtres Fa# → Fa), une voix par « corde ».
// • 10 voix principales + voix secondaire associée (comme sur l'instrument).
//   omni1 / omni2 : « Mellow Pulse » recréé par synthèse (onde à impulsions d'un diviseur d'octaves,
//   filtre passe-bas fixe façon RC, enveloppe percussive) ; « Tremolo Pulse » = même son avec trémolo.
//   Harpe, piano, guitare, piano FM, orgue, vibraphone : vrais échantillons de la banque MusiMix.
//   Célesta, banjo, cordes synthé, nappe : synthèse.
// • Section accords + basse (continue en manuel, rythmée en auto), 10 rythmes, 2 batteries analogiques
//   synthétisées (OM-108 moderne / « Classic » OM-84).

import { sharedBank } from '../keys/sounds.js';
import { FxChain } from '../fx.js';
import { OM84 } from './om84.js';

export const ROOTS = ['D♭', 'A♭', 'E♭', 'B♭', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F♯'];
export const ROOT_PC = [1, 8, 3, 10, 5, 0, 7, 2, 9, 4, 11, 6];
export const TYPES = {
  M: { iv: [0, 4, 7], sfx: '' }, m: { iv: [0, 3, 7], sfx: 'm' }, 7: { iv: [0, 4, 10], sfx: '7' },
  maj7: { iv: [0, 4, 11], sfx: 'maj7' }, m7: { iv: [0, 3, 10], sfx: 'm7' }, aug: { iv: [0, 4, 8], sfx: 'aug' },
  dim: { iv: [0, 3, 9], sfx: 'dim' }, sus4: { iv: [0, 5, 7], sfx: 'sus4' }, add9: { iv: [0, 4, 2], sfx: 'add9' },
};
export const chordName = (c) => (c ? ROOTS[ROOT_PC.indexOf(c.pc)] + TYPES[c.type].sfx : '');

export const VOICES = [
  { id: 'omni1', label: 'omni1', main: 'pulse', sub: 'tremolo', note: 'Le vrai son de l’OM-84 enregistré : Main = Voice2 (mellow), Sub = Voice1 (tremolo)' },
  { id: 'omni2', label: 'omni2', main: 'pulse', sub: 'strings', note: 'Vrai OM-84 Voice2 (mellow) + cordes synthé' },
  { id: 'harp', gain: 1.8, label: 'harp', main: 'bank:harp', sub: 'strings', note: 'Harpe de concert' },
  { id: 'celeste', gain: 0.85, label: 'celeste', main: 'celeste', sub: 'strings', note: 'Célesta, doux et cristallin' },
  { id: 'eguitar', gain: 2.3, subGain: 1.6, label: 'e.guitar', main: 'bank:eguitar', sub: 'bank:distguitar', note: 'Guitare électrique : Main = son clair, Sub = saturé (dose le crunch pour le blues ou le rock)' },
  { id: 'nylon', gain: 2.3, label: 'nylon', main: 'bank:nylon', sub: 'strings', note: 'Guitare classique (cordes nylon)' },
  { id: 'folk', gain: 2.3, label: 'folk', main: 'bank:steel', sub: 'strings8', note: 'Guitare folk (cordes acier)' },
  { id: 'organ', gain: 1.7, label: 'organ', main: 'bank:organ', sub: 'strings8', note: 'Orgue Hammond' },
  { id: 'vibes', gain: 1.2, label: 'vibes', main: 'bank:vibes', sub: 'strings', note: 'Vibraphone : tape plutôt que glisser' },
  { id: 'yamaha', gain: 2.1, label: 'yamaha', main: 'bank:grand', sub: 'strings', note: 'Piano à queue Yamaha C5' },
];

// batterie de l'OM-84 (notes de l'échantillonneur Omni-84)
const OM84_DRUM = { kick: [36, 37, 38], snare: [48, 47], ghost: [43, 44], hat: [49, 50], hatF: [51], hatO: [53, 54], rim: [45, 46], clave: [55, 56], tamb: [52] };

export const RHYTHMS = [
  { id: 'rock1', label: 'rock1' }, { id: 'rock2', label: 'rock2' }, { id: 'slowrock', label: 'slow rock' },
  { id: 'country', label: 'country' }, { id: 'swing', label: 'swing' },
  { id: 'disco', label: 'disco' }, { id: 'hiphop', label: 'hip hop' }, { id: 'funk', label: 'funk' },
  { id: 'bossanova', label: 'bossanova' }, { id: 'waltz', label: 'waltz' },
];

// motifs : sub = pas par temps ; R = fondamentale, 5 = quinte, 3 = tierce, 6 = sixte, O = octave, A = fondamentale/quinte en alternance
const PAT = {
  rock1: { sub: 4, beats: 4, kick: 'x.......x.x.....', snare: '....x.......x...', hat: 'x.x.x.x.x.x.x.x.', bass: 'R.......5.R.....', chord: 'c...c...c...c...' },
  rock2: { sub: 4, beats: 4, kick: 'x.....x.x.x.....', snare: '....x.......x..g', hat: 'XxxxXxxxXxxxXxxx', bass: 'R.....R.5...5.R.', chord: '..c...c...c...c.' },
  slowrock: { sub: 3, beats: 4, kick: 'x.....x.....', snare: '...x.....x..', hat: 'Xxxxxxxxxxxx', bass: 'R.....5.....', chord: '.cc.cc.cc.cc' },
  country: { sub: 4, beats: 4, kick: 'x.......x.......', snare: '....x.......x...', hat: 'x.x.x.x.x.x.x.x.', bass: 'A.......5.......', chord: '....c.......c...' },
  swing: { sub: 3, beats: 4, kick: 'g.....g.....', ride: 'x..x.xx..x.x', hatF: '...x.....x..', bass: 'R..3..5..6..', chord: '...c.....c..' },
  disco: { sub: 4, beats: 4, kick: 'x...x...x...x...', clap: '....x.......x...', hat: 'x...x...x...x...', hatO: '..x...x...x...x.', bass: 'R.O.R.O.R.O.R.O.', chord: '..c...c...c...c.' },
  hiphop: { sub: 4, beats: 4, kick: 'x......x..x.....', snare: '........x.......', clap: '........x.......', hat: 'x.x.x.x.xxx.x.xx', bass: 'L......L..L.....', chord: 'C...............' },
  funk: { sub: 4, beats: 4, kick: 'x.....x...x..x..', snare: '....x..g.g..x..g', hat: 'XxxxXxxxXxxxXxxx', bass: 'R..O..R.5..R.O..', chord: '.c..c..c.c...c..' },
  bossanova: { sub: 4, beats: 4, kick: 'g..gg..gg..gg..g', rim: 'x..x..x...x..x..', shaker: 'xxxxxxxxxxxxxxxx', bass: 'R..5....R..5....', chord: 'c..c..c...c..c..' },
  waltz: { sub: 2, beats: 3, kick: 'x.....', snare: '..x.x.', hat: 'x.x.x.', bass: 'A.....', chord: '..c.c.' },
};

const mtof = (m, a4 = 440) => a4 * 2 ** ((m - 69) / 12);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/**
 * Notes de la strumplate (13 cordes, comme l'OM-84) : par octave Fa#→Fa, la fondamentale, la tierce puis
 * la quinte (ou la 7e) ramenées dans la fenêtre — d'où l'ordre « en zigzag » typique — et la fondamentale
 * tout en haut. Son réel : de Fa#3 à Fa8.
 */
export const STRINGS = 13;
export function zoneNotes(chord, transpose = 0) {
  if (!chord) return [];
  const pcs = TYPES[chord.type].iv.map((i) => (chord.pc + transpose + i + 120) % 12);
  const out = [];
  for (let o = 0; o < 4; o++) for (const pc of pcs) out.push(54 + o * 12 + ((pc - 6 + 12) % 12));
  out.push(54 + 48 + ((pcs[0] - 6 + 12) % 12));
  return out;
}

export class OmniEngine extends EventTarget {
  constructor() {
    super();
    this.p = {
      master: 0.7, sustain: 0.8, main: 0.75, sub: 0.25, tempo: 0.5, rhythmVol: 0.0, chordVol: 0.0,
      voice: 'omni1', rhythm: 'rock1', auto: false, hold: true, syncStart: true, keyboard: false,
      classic: false, transpose: 0, tune: 0, octave: 0, reverb: 0.18,
      // qualité du son : 'auto' (léger sur téléphone ou petit processeur), 'full' (joli son), 'light' (sûr : jamais saturé)
      quality: 'auto',
    };
    this.chord = null;
    this.zones = new Map(); // corde → voix
    this.kbVoices = new Map();
    this.running = false;
  }

  /** Le mode léger convient-il à cet appareil ? (téléphone, ou processeur / mémoire modestes) */
  static autoLight() {
    const phone = /Android|iPhone|iPod/i.test(navigator.userAgent) && Math.min(screen.width, screen.height) < 600;
    const small = (navigator.hardwareConcurrency || 8) <= 4 || (navigator.deviceMemory || 8) <= 3;
    return phone || small;
  }

  get light() { return this.p.quality === 'light' || (this.p.quality !== 'full' && OmniEngine.autoLight()); }

  async init() {
    if (this.ctx) return;
    const AC = window.AudioContext || window.webkitAudioContext;
    const light = this.lightOn = this.light;
    // mode léger : moins d'échantillons à calculer (32 kHz) et tampon plus grand (~60 ms) → plus de craquements
    const opts = light ? [{ latencyHint: 0.06, sampleRate: 32000 }, { latencyHint: 0.06 }, { latencyHint: 'balanced' }] : [{ latencyHint: 'interactive' }];
    for (const o of opts) { try { this.ctx = new AC(o); break; } catch { /* option suivante */ } }
    if (!this.ctx) this.ctx = new AC();
    const c = this.ctx;
    this.out = c.createGain();
    const lim = c.createDynamicsCompressor();
    // mode léger : bien plus de marge (le son ne frappe presque jamais le limiteur → pas de saturation)
    if (light) { lim.threshold.value = -14; lim.knee.value = 10; lim.ratio.value = 4; lim.attack.value = 0.003; lim.release.value = 0.2; }
    else { lim.threshold.value = -9; lim.knee.value = 6; lim.ratio.value = 8; lim.attack.value = 0.001; lim.release.value = 0.12; }
    // écrêteur doux après le limiteur : le son ne peut jamais dépasser le maximum (plus de grésillement)
    const clip = c.createWaveShaper();
    const N = 4096, cv = new Float32Array(N);
    for (let i = 0; i < N; i++) { const x = (i / (N - 1)) * 2 - 1, a = Math.abs(x); cv[i] = Math.sign(x) * (a < 0.7 ? a : 0.7 + 0.25 * Math.tanh((a - 0.7) / 0.25)); }
    clip.curve = cv; clip.oversample = light ? 'none' : '4x';
    this.fx = new FxChain(c, { info: () => ({ bpm: this.bpm }) });
    this.out.connect(this.fx.input);
    this.fx.output.connect(lim).connect(clip).connect(c.destination);
    this.bus = {};
    for (const k of ['main', 'sub', 'chord', 'bass', 'drums', 'kb']) { this.bus[k] = c.createGain(); this.bus[k].connect(this.out); }
    // trémolo commun (un seul oscillateur basse fréquence, comme sur le circuit analogique)
    // « Tremolo Pulse » mesuré : trémolo carré à 3,45 Hz, fronts adoucis (~50 ms), niveau bas ≈ 30 %
    this.trem = c.createGain(); this.trem.gain.value = 0.62;
    const lfo = c.createOscillator(); lfo.type = 'square'; lfo.frequency.value = 3.45;
    const sm = c.createBiquadFilter(); sm.type = 'lowpass'; sm.frequency.value = 9; sm.Q.value = 0.5;
    const lg = c.createGain(); lg.gain.value = 0.38;
    lfo.connect(sm).connect(lg).connect(this.trem.gain); lfo.start();
    this.trem.connect(this.bus.sub);
    this.noise = this._noiseBuf();
    this.waves = {};
    this.bank = sharedBank();
    this._applyFx(); this._applyVols();
    this.setVoice(this.p.voice);
    for (const id of ['om84-v2', 'om84-v1', 'om84-bass', 'om84-drums']) this.bank.load(id);
    c.resume?.();
  }

  resume() { return this.ctx?.resume?.(); }

  /** Change de qualité de son tout de suite (recrée le moteur audio, garde l'accord en cours). */
  async reinit() {
    if (!this.ctx) return;
    const chord = this.chord, was = this.running;
    try { this.stopRhythm(); } catch { /* */ }
    try { await this.ctx.close(); } catch { /* */ }
    this.ctx = null; this.zones.clear(); this.kbVoices.clear(); this.sustained = []; this.chord = null;
    await this.init();
    await this.resume();
    if (chord) this.setChord(chord);
    if (was && !this.running) this.startRhythm();
  }

  get bpm() { return Math.round(50 * (220 / 50) ** this.p.tempo); }
  get a4() { return 440 + this.p.tune; }

  set(k, v) {
    this.p[k] = v;
    if (!this.ctx) return;
    if (['master', 'main', 'sub', 'rhythmVol', 'chordVol'].includes(k)) this._applyVols();
    if (k === 'reverb') this._applyFx();
    if (k === 'voice') this.setVoice(v);
    if (k === 'transpose' || k === 'tune') this._chordSound();
    if (k === 'auto' || k === 'chordVol') this._chordSound();
    if (k === 'syncStart' && !v && !this.running) this.startRhythm();
  }

  _applyVols() {
    const t = this.ctx.currentTime, s = (g, v) => g.gain.setTargetAtTime(v, t, 0.02);
    s(this.out, this.p.master ** 1.5 * (this.lightOn ? 0.55 : 0.95));
    s(this.bus.main, this.p.main ** 1.4 * (this.voice?.gain || 1));
    s(this.bus.sub, this.p.sub ** 1.4 * (this.voice?.subGain || 1));
    s(this.bus.kb, Math.max(this.p.main, this.p.sub) ** 1.4);
    s(this.bus.chord, this.p.chordVol ** 1.5 * 0.9);
    s(this.bus.bass, this.p.chordVol ** 1.5 * 1.1);
    s(this.bus.drums, this.p.rhythmVol ** 1.5 * 0.85);
  }

  _applyFx() {
    const r = this.p.reverb;
    // mode léger : réverbe plus courte (moins de calcul)
    this.fx.set({ reverb: { on: r > 0.01, type: 'plate', mix: r * 0.9, size: this.lightOn ? 0.45 : 0.9, damp: 0.45, lowcut: 220 } });
  }

  setVoice(id) {
    const v = VOICES.find((x) => x.id === id) || VOICES[0];
    this.voice = v;
    if (this.bus) this._applyVols();
    const banks = [v.main, v.sub].filter((x) => x?.startsWith('bank:')).map((x) => x.slice(5));
    if (banks.length) {
      this.loadingVoice = banks.some((b) => !this.bank.ready(b));
      Promise.all(banks.map((b) => this.bank.load(b))).then(() => { this.loadingVoice = false; this.dispatchEvent(new Event('loaded')); });
    }
  }

  // ───────────────────────────── accords ──
  setChord(ch) {
    const same = ch && this.chord && ch.pc === this.chord.pc && ch.type === this.chord.type;
    this.chord = ch;
    if (ch && this.p.syncStart && !this.running && this.p.rhythmVol > 0.001) this.startRhythm();
    if (ch && this.p.syncStart && !this.running && this.p.auto) this.startRhythm();
    if (!same) this._chordSound();
    this.dispatchEvent(new Event('chord'));
  }

  /** Section accords : en manuel, accord + basse tenus ; en auto, joués par le rythme. */
  _chordSound() {
    const c = this.ctx; if (!c) return;
    const t = c.currentTime;
    for (const v of this.sustained || []) this._release(v, t, 0.06);
    this.sustained = [];
    if (!this.chord || this.p.auto || this.p.keyboard) return;
    const ns = this._chordVoicing();
    for (const m of ns) this.sustained.push(this._organ(m, t, this.bus.chord, 0.16, true));
    this.sustained.push(this._bassNote(this._bassMidi('R'), t, true));
  }

  _chordVoicing() {
    // comme l'OM-84 : les 3 notes dans l'octave Fa#3 → Fa4
    const pcs = TYPES[this.chord.type].iv.map((i) => (this.chord.pc + this.p.transpose + i + 120) % 12);
    return pcs.map((pc) => 54 + ((pc - 6 + 12) % 12)).sort((a, b) => a - b);
  }

  _bassMidi(sym, bar = 0) {
    const ch = this.chord; if (!ch) return null;
    const iv = TYPES[ch.type].iv;
    const root = (ch.pc + this.p.transpose + 120) % 12;
    let off = 0;
    if (sym === '5' || (sym === 'A' && bar % 2)) off = ch.type === 'dim' ? 6 : ch.type === 'aug' ? 8 : 7;
    else if (sym === '3') off = iv[1] <= 4 ? iv[1] : 4;
    else if (sym === '6') off = ch.type === 'm' || ch.type === 'm7' ? 10 : 9;
    else if (sym === 'O') off = 12;
    const base = 42 + ((root - 6 + 12) % 12); // basse de l'OM-84 : Fa#2 → Fa3
    const m = base + off;
    return m > 54 && off !== 12 ? m - 12 : m; // la quinte passe dessous (jusqu'à Do2)
  }

  // ───────────────────────────── strumplate ──
  /** Joue une corde (0…11). hold : le doigt reste dessus. */
  strum(i, { hold = false } = {}) {
    const c = this.ctx; if (!c || !this.chord) return;
    const ns = zoneNotes(this.chord, this.p.transpose);
    const m = ns[i]; if (m == null) return;
    const t = c.currentTime + 0.002;
    const old = this.zones.get(i);
    if (old) for (const v of old) this._release(v, t, 0.012);
    const vs = this._voiceNotes(m, t, hold);
    this.zones.delete(i); // réinsertion : l'ordre de la Map = de la plus ancienne à la plus récente
    this.zones.set(i, vs);
    // mode léger : 6 cordes qui sonnent à la fois au plus (les plus anciennes s'effacent vite) → pas d'empilement
    const cap = this.lightOn ? 6 : 13;
    for (const [k, old2] of this.zones) {
      if (this.zones.size <= cap) break;
      for (const v of old2) this._release(v, t, 0.05);
      this.zones.delete(k);
    }
    this.dispatchEvent(new CustomEvent('note', { detail: { i, m } }));
  }

  /** Le doigt quitte la corde : la note s'éteint selon le Sustain. */
  unhold(i) {
    const vs = this.zones.get(i);
    if (!vs) return;
    const t = this.ctx.currentTime;
    for (const v of vs) if (v.held) { v.held = false; this._decay(v, t, false); }
  }

  get T60() { return 0.22 * 45 ** this.p.sustain; } // 0,2 s → 10 s

  _voiceNotes(m, t, hold) {
    const v = this.voice, out = [];
    const sub = v.sub;
    // voix principale
    if (this.p.main > 0.001) {
      let n = null;
      if (v.main === 'pulse') n = this._om84('om84-v2', m, t, this.bus.main, 0.3, 'v2') || this._omni(m, t, this.bus.main, 'v2');
      else if (v.main === 'celeste') n = this._celeste(m, t, this.bus.main);
      else if (v.main === 'banjo') n = this._banjo(m, t, this.bus.main);
      else n = this._sample(v.main.slice(5), m, t, this.bus.main);
      if (n) out.push(n);
    }
    // voix secondaire
    if (this.p.sub > 0.001) {
      let n = null;
      if (sub === 'tremolo') n = this._om84('om84-v1', m, t, this.bus.sub, 0.235, 'v1') || this._omni(m, t, this.trem, 'v1');
      else if (sub === 'strings') n = this._strings(m, t, this.bus.sub, false);
      else if (sub === 'strings8') n = this._strings(m, t, this.bus.sub, true);
      else if (sub === 'pad') n = this._pad(m, t, this.bus.sub);
      else if (sub.startsWith('bank:')) n = this._sample(sub.slice(5), m, t, this.bus.sub);
      if (n) out.push(n);
    }
    // OM-84 : la note dure pareil que le doigt reste posé ou non
    if (v.main === 'pulse') hold = false;
    for (const n of out) { n.t0 = t; n.att ??= 0.004; if (v.main === 'pulse' && !n.natT) n.natural = false; n.held = hold; if (!hold) this._decay(n, t); else this._holdEnv(n, t); }
    return out;
  }

  _env(g, t, amp, att = 0.003) {
    // niveau « de repos » = niveau de la note (et pas 1, la valeur par défaut) : si une commande arrive
    // en retard sur le calcul du son (téléphone, accords en fond), la note ne peut plus partir 20 fois trop fort
    g.gain.value = amp;
    g.gain.cancelScheduledValues(t);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(amp, t + att);
  }

  /** Niveau de l'enveloppe à l'instant ts (suivi côté JS : plus sûr que relire l'AudioParam). */
  _valAt(n, ts) {
    const a = n.amp, s0 = (n.t0 ?? 0) + (n.att || 0);
    if (ts <= s0) return a;
    if (n.dStart != null && ts >= n.dStart) return n.dBase * Math.exp(-(ts - n.dStart) / n.dTc);
    if (n.mode === 'hold') return a * 0.7 + a * 0.3 * Math.exp(-(ts - s0) / 0.6);
    return a;
  }

  _rampFrom(n, ts) {
    const g = n.env.gain, v = this._valAt(n, ts);
    try { g.cancelScheduledValues(ts); g.setValueAtTime(v, ts); } catch { /* */ }
    return v;
  }

  _decay(n, t, fresh = true) {
    // échantillons qui s'éteignent d'eux-mêmes (piano, harpe…) : on ne raccourcit que si le Sustain est plus court
    const T = this.T60 * (n.tMul || 1);
    if (n.natural && this.p.sustain > 0.9) return;
    if (n.natT && T >= n.natT * 0.95) return; // vrai OM-84 : il s'éteint déjà tout seul à ce rythme
    const g = n.env.gain;
    const ts = Math.max(t, (n.t0 ?? t) + (n.att || 0));
    const base = fresh ? n.amp : this._rampFrom(n, ts); // après un doigt posé : on repart du niveau actuel
    g.setTargetAtTime(0, ts, T / 6.9);
    n.dStart = ts; n.dTc = T / 6.9; n.dBase = base; n.mode = 'decay';
    const end = ts + T * 1.1 + 0.1;
    n.stopAt?.(end);
  }

  _holdEnv(n, t) {
    // doigt posé : le son reste (léger fléchissement), puis s'éteint au lâcher
    n.mode = 'hold';
    n.env.gain.setTargetAtTime(n.amp * 0.7, t + (n.att || 0.004), 0.6);
  }

  _release(n, t, tc = 0.04) {
    if (!n || n.dead) return;
    n.dead = true;
    const ts = Math.max(t, n.t0 ?? t);
    this._rampFrom(n, ts);
    n.env.gain.setTargetAtTime(0, ts, tc);
    n.stopAt?.(ts + tc * 8);
  }

  _wave(duty) {
    const k = duty.toFixed(2);
    if (this.waves[k]) return this.waves[k];
    const N = 96, re = new Float32Array(N), im = new Float32Array(N);
    for (let h = 1; h < N; h++) im[h] = (2 / (h * Math.PI)) * Math.sin(h * Math.PI * duty);
    return (this.waves[k] = this.ctx.createPeriodicWave(re, im, { disableNormalization: false }));
  }

  /** Onde périodique à partir d'un spectre mesuré (dB par harmonique) ; rend { wave, rms }. */
  _tableWave(key, db) {
    this.tw ||= new Map();
    if (this.tw.has(key)) return this.tw.get(key);
    const n = db.length + 1, re = new Float32Array(n), im = new Float32Array(n);
    let e = 0;
    db.forEach((d, i) => { const a = d <= -59 ? 0 : 10 ** (d / 20); im[i + 1] = a; e += a * a / 2; });
    const w = { wave: this.ctx.createPeriodicWave(re, im, { disableNormalization: true }), rms: Math.sqrt(e) };
    this.tw.set(key, w);
    return w;
  }

  _nearest(tab, m) {
    let best = null, bd = 1e9;
    for (const k of Object.keys(tab)) { const d = Math.abs(+k - m); if (d < bd) { bd = d; best = +k; } }
    return best;
  }

  /** Voix omni (OM-84) : spectre mesuré note par note, niveau d'origine, attaque 4 ms. */
  _omni(m, t, dest, v) {
    const c = this.ctx;
    const k = this._nearest(OM84[v], m);
    const w = this._tableWave(v + k, OM84[v][k]);
    const lvl = 10 ** ((OM84['l' + v][k] ?? -10) / 20);
    const o = c.createOscillator(); o.setPeriodicWave(w.wave); o.frequency.value = mtof(m, this.a4);
    const env = c.createGain();
    const amp = (0.085 * lvl) / w.rms;
    this._env(env, t, amp, 0.0012);
    o.connect(env).connect(dest);
    o.start(t);
    o.onended = () => { try { env.disconnect(); } catch { /* */ } };
    // durée d'extinction mesurée pour cette note (≈ 4 à 6 s), mise à l'échelle par le Sustain
    const t60 = OM84['t' + v]?.[k] || 4.7;
    return { env, amp, att: 0.0012, tMul: t60 / 4.7, stopAt: (x) => { try { o.stop(x); } catch { /* */ } } };
  }

  /** « Mellow Pulse » : impulsions du diviseur, passe-bas fixe (les aigus deviennent presque purs) + petit éclat d'attaque. */
  _pulse(m, t, dest, { duty, cut, amp }) {
    const c = this.ctx;
    const o = c.createOscillator(); o.setPeriodicWave(this._wave(duty)); o.frequency.value = mtof(m, this.a4);
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 0.55;
    lp.frequency.setValueAtTime(cut * 2.2, t); lp.frequency.setTargetAtTime(cut, t, 0.06);
    const lp2 = c.createBiquadFilter(); lp2.type = 'lowpass'; lp2.frequency.value = cut * 1.6; lp2.Q.value = 0.5;
    const env = c.createGain();
    const a = amp * (m > 84 ? 1.25 : 1);
    this._env(env, t, a, 0.002);
    o.connect(lp).connect(lp2).connect(env).connect(dest);
    o.start(t);
    const n = { env, amp: a, att: 0.002, stopAt: (w) => { try { o.stop(w); } catch { /* */ } } };
    o.onended = () => { try { env.disconnect(); } catch { /* */ } };
    return n;
  }

  _sample(id, m, t, dest) {
    const inst = this.bank.get(id);
    if (!inst || !inst.zones.length) return null;
    const env = this.ctx.createGain(); env.connect(dest);
    const amp = 0.55;
    env.gain.value = amp;
    env.gain.setValueAtTime(amp, t);
    const v = inst.noteOn(this.ctx, env, m, 0.7, t);
    if (!v) return null;
    return { env, amp, natural: !inst.sustain, tMul: inst.sustain ? 1 : 1.4, stopAt: (w) => { try { v.src.stop(w); } catch { /* */ } } };
  }

  /** Coup bref d'OM-84 (basse du rythme, batterie) : l'enregistrement tel quel ; len > 0 = tenue plus longue (coupée après). */
  _om84Hit(id, m, t, dest, amp, len = 0) {
    const inst = this.bank.get(id);
    if (!inst || !inst.zones.length) return null;
    const c = this.ctx;
    const env = c.createGain(); env.connect(dest);
    env.gain.value = amp; env.gain.setValueAtTime(amp, t);
    const v = inst.noteOn(c, env, m, 1, t);
    if (!v) { env.disconnect(); return null; }
    if (this.p.tune && id !== 'om84-drums') v.src.detune.value = 1200 * Math.log2(this.a4 / 440);
    v.src.onended = () => { try { env.disconnect(); } catch { /* */ } };
    if (len) { env.gain.setTargetAtTime(0, t + len, 0.02); try { v.src.stop(t + len + 0.2); } catch { /* */ } }
    return { env, amp, t0: t, att: 0.001, stopAt: (w) => { try { v.src.stop(w); } catch { /* */ } } };
  }

  /** Vraie note d'OM-84 (enregistrement) ; null tant que la banque n'est pas chargée → son recréé. */
  _om84(id, m, t, dest, amp, tab) {
    const inst = this.bank.get(id);
    if (!inst || !inst.zones.length) return null;
    const c = this.ctx;
    const env = c.createGain(); env.connect(dest);
    env.gain.value = amp;
    env.gain.setValueAtTime(amp, t);
    const v = inst.noteOn(c, env, m, 1, t);
    if (!v) return null;
    if (this.p.tune) v.src.detune.value = 1200 * Math.log2(this.a4 / 440); // réglage fin (La = 440 + tune Hz)
    v.src.onended = () => { try { env.disconnect(); } catch { /* */ } };
    const k = this._nearest(OM84[tab], m);
    const natT = OM84['t' + tab]?.[k] || 4.7;
    return { env, amp, att: 0.001, natT, tMul: natT / 4.7, stopAt: (w) => { try { v.src.stop(w); } catch { /* */ } } };
  }

  /** Célesta : barre frappée (fondamentale + partiels aigus brefs) + petit choc de marteau. */
  _celeste(m, t, dest) {
    const c = this.ctx, f = mtof(m, this.a4);
    const env = c.createGain(); env.connect(dest);
    const amp = 0.16;
    this._env(env, t, amp, 0.001);
    const parts = [[1, 1, 1], [2, 0.08, 0.5], [4.02, 0.32, 0.22], [10.2, 0.08, 0.06]];
    const oscs = [];
    for (const [r, a, dmul] of parts) {
      if (f * r > c.sampleRate / 2.2) continue;
      const o = c.createOscillator(); o.frequency.value = f * r;
      const g = c.createGain(); g.gain.setValueAtTime(a, t); g.gain.setTargetAtTime(0, t, (0.9 * dmul) / (1 + f / 2000));
      o.connect(g).connect(env); o.start(t); oscs.push(o);
    }
    const nz = c.createBufferSource(); nz.buffer = this.noise;
    const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = Math.min(9000, f * 6); bp.Q.value = 2;
    const ng = c.createGain(); ng.gain.setValueAtTime(0.12, t); ng.gain.setTargetAtTime(0, t, 0.004);
    nz.connect(bp).connect(ng).connect(env); nz.start(t); nz.stop(t + 0.05);
    return { env, amp, att: 0.001, tMul: 0.7, stopAt: (w) => oscs.forEach((o) => { try { o.stop(w); } catch { /* */ } }) };
  }

  /** Banjo : corde pincée (Karplus-Strong) + caisse à peau (résonance vers 1 kHz). */
  _banjo(m, t, dest) {
    const c = this.ctx;
    const buf = this._ks(m);
    const s = c.createBufferSource(); s.buffer = buf;
    const pk = c.createBiquadFilter(); pk.type = 'peaking'; pk.frequency.value = 1050; pk.Q.value = 1.4; pk.gain.value = 7;
    const hp = c.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 140;
    const env = c.createGain(); const amp = 0.34;
    env.gain.value = amp;
    env.gain.setValueAtTime(amp, t);
    s.connect(pk).connect(hp).connect(env).connect(dest); s.start(t);
    return { env, amp, natural: true, tMul: 0.6, stopAt: (w) => { try { s.stop(w); } catch { /* */ } } };
  }

  _ks(m) {
    this.ksCache ||= new Map();
    if (this.ksCache.has(m)) return this.ksCache.get(m);
    const sr = this.ctx.sampleRate, f = mtof(m, this.a4);
    const len = Math.round(sr * 1.6);
    // boucle : retard entier + moyenne (½ échantillon) + passe-tout (fraction) = une période exacte
    const D = sr / f - 0.5, Ni = Math.floor(D), frac = D - Ni, a = (1 - frac) / (1 + frac);
    const out = new Float32Array(len);
    let seed = m * 9973 + 7;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return (seed / 2147483647) * 2 - 1; };
    // excitation : bruit, pincé près du chevalet (filtre en peigne) → son brillant de banjo
    const pos = Math.max(1, Math.round(Ni * 0.12));
    for (let i = 0; i < Ni; i++) out[i] = rnd();
    for (let i = Ni - 1; i >= pos; i--) out[i] -= out[i - pos] * 0.92;
    const damp = 0.9965 - Math.min(0.02, f / 150000);
    let apIn = 0, apOut = 0;
    for (let n = Ni; n < len; n++) {
      const s0 = damp * 0.5 * (out[n - Ni] + (n - Ni - 1 >= 0 ? out[n - Ni - 1] : 0));
      const v = a * s0 + apIn - a * apOut;
      apIn = s0; apOut = v;
      out[n] = v;
    }
    let pk = 0; for (let i = 0; i < len; i++) pk = Math.max(pk, Math.abs(out[i]));
    for (let i = 0; i < len; i++) out[i] /= pk || 1;
    const fade = Math.round(sr * 0.003);
    for (let i = 0; i < fade; i++) out[i] *= i / fade;
    const buf = this.ctx.createBuffer(1, len, sr); buf.copyToChannel(out, 0);
    this.ksCache.set(m, buf);
    return buf;
  }

  /** Cordes synthé : scies désaccordées, attaque douce, plus plates que de vraies cordes. */
  _strings(m, t, dest, octave) {
    const c = this.ctx, f = mtof(m, this.a4);
    const env = c.createGain(); env.connect(dest);
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = Math.min(3200, f * 6 + 800); lp.Q.value = 0.4;
    lp.connect(env);
    const amp = 0.06;
    this._env(env, t, amp, 0.14);
    const oscs = [];
    const dets = this.lightOn ? (octave ? [[-7, 1], [0, 2]] : [[-8, 1], [8, 1]]) : octave ? [[-7, 1], [7, 1], [0, 2]] : [[-8, 1], [0, 1], [8, 1]];
    for (const [d, mul] of dets) {
      const o = c.createOscillator(); o.type = 'sawtooth'; o.frequency.value = f * mul; o.detune.value = d;
      const g = c.createGain(); g.gain.value = mul > 1 ? 0.6 : 1;
      o.connect(g).connect(lp); o.start(t); oscs.push(o);
    }
    return { env, amp, att: 0.14, tMul: 1.3, stopAt: (w) => oscs.forEach((o) => { try { o.stop(w); } catch { /* */ } }) };
  }

  /** Nappe douce : triangles + carré grave, très filtrés. */
  _pad(m, t, dest) {
    const c = this.ctx, f = mtof(m, this.a4);
    const env = c.createGain(); env.connect(dest);
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 1300; lp.Q.value = 0.6; lp.connect(env);
    const amp = 0.1;
    this._env(env, t, amp, 0.25);
    const oscs = [];
    for (const [type, mul, d, g0] of [['triangle', 1, -5, 1], ['triangle', 1, 6, 1], ['square', 0.5, 0, 0.25]]) {
      const o = c.createOscillator(); o.type = type; o.frequency.value = f * mul; o.detune.value = d;
      const g = c.createGain(); g.gain.value = g0; o.connect(g).connect(lp); o.start(t); oscs.push(o);
    }
    return { env, amp, att: 0.25, tMul: 1.5, stopAt: (w) => oscs.forEach((o) => { try { o.stop(w); } catch { /* */ } }) };
  }

  /** Note de la section accords : carré symétrique très brillant (h3 à −2,5 dB, mesuré). */
  _organ(m, t, dest, amp, sustain, dur = 0.22) {
    const c = this.ctx, w = this._tableWave('chord', OM84.chord);
    const o = c.createOscillator(); o.setPeriodicWave(w.wave); o.frequency.value = mtof(m, this.a4);
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 6000; lp.Q.value = 0.5;
    const env = c.createGain();
    const a = (amp * 0.26) / w.rms;
    o.connect(lp).connect(env).connect(dest);
    this._env(env, t, a, 0.003);
    if (!sustain) env.gain.setTargetAtTime(0, t + 0.01, dur / 3);
    o.start(t);
    const stopAt = (x) => { try { o.stop(x); } catch { /* */ } };
    if (!sustain) stopAt(t + dur * 3);
    return { env, amp: a, stopAt, t0: t, att: 0.003 };
  }

  /** Basse : spectre mesuré ; tenue en manuel (+13 dB / une note d'accord), pincée en auto (−20 dB à 0,42 s, coupée à 0,48 s). */
  _bassNote(m, t, sustain, dur = 0.4, long = false) {
    if (m == null) return null;
    if (!sustain) { const r = this._om84Hit('om84-bass', m, t, this.bus.bass, 0.63, long ? Math.max(0.6, dur) : 0); if (r) return r; }
    const c = this.ctx, w = this._tableWave('bass', OM84.bass);
    const o = c.createOscillator(); o.setPeriodicWave(w.wave); o.frequency.value = mtof(m, this.a4);
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = sustain ? 900 : 2500; lp.Q.value = 0.5;
    const env = c.createGain();
    o.connect(lp).connect(env).connect(this.bus.bass);
    const amp = (sustain ? 0.16 : 0.2) / w.rms;
    this._env(env, t, amp, 0.005);
    let end = 0;
    if (!sustain) {
      const len = long ? Math.max(0.6, dur) : 0.48;
      env.gain.setTargetAtTime(0, t + 0.01, long ? len / 2 : 0.18);
      env.gain.setTargetAtTime(0, t + len, 0.01);
      end = t + len + 0.1;
    }
    o.start(t);
    const stopAt = (x) => { try { o.stop(x); } catch { /* */ } };
    if (end) stopAt(end);
    return { env, amp, stopAt, t0: t, att: 0.005 };
  }

  // ───────────────────────────── arrêt instantané ──
  instantOff() {
    const t = this.ctx?.currentTime || 0;
    for (const vs of this.zones.values()) for (const v of vs) this._release(v, t, 0.03);
    this.zones.clear();
    for (const v of this.sustained || []) this._release(v, t, 0.03);
    this.sustained = [];
    for (const v of this.kbVoices.values()) this._release(v, t, 0.03);
    this.kbVoices.clear();
    if (this.p.syncStart) this.stopRhythm();
    this.chord = null;
    this.dispatchEvent(new Event('chord'));
  }

  // ───────────────────────────── mode clavier ──
  keyOn(m) {
    const c = this.ctx; if (!c) return;
    const t = c.currentTime + 0.002;
    const mm = m + this.p.octave * 12;
    if (this.voice.id === 'omni1') { // monophonique, son constant
      for (const v of this.kbVoices.values()) this._release(v, t, 0.008);
      this.kbVoices.clear();
    }
    const vs = [];
    if (this.voice.main === 'pulse') vs.push(this._kbPulse(mm, t, this.bus.kb, 1));
    else { const n = this._voiceNotes(mm, t, true); vs.push(...n); }
    if (this.voice.id === 'omni1' || this.voice.id === 'omni2') vs.push(this._kbPulse(mm + 12, t, this.bus.sub, 0.5));
    for (const v of vs) if (v) { v.held = true; v.t0 ??= t; v.att ??= 0.004; if (!v.mode) v.mode = 'sustain'; }
    this.kbVoices.set(m, vs);
    this.kbStack = [...(this.kbStack || []).filter((x) => x !== m), m];
  }

  _kbPulse(m, t, dest, g) {
    const c = this.ctx, k = this._nearest(OM84.kb, m), w = this._tableWave('kb' + k, OM84.kb[k]);
    const o = c.createOscillator(); o.setPeriodicWave(w.wave); o.frequency.value = mtof(m, this.a4);
    const env = c.createGain(); const amp = (0.1 * g) / w.rms;
    o.connect(env).connect(dest); this._env(env, t, amp, 0.004); o.start(t);
    return { env, amp, stopAt: (x) => { try { o.stop(x); } catch { /* */ } } };
  }

  keyOff(m) {
    const vs = this.kbVoices.get(m);
    if (!vs) return;
    const t = this.ctx.currentTime;
    for (const v of vs) if (v) this._release(v, t, this.voice.main === 'pulse' ? 0.03 : Math.max(0.05, this.T60 / 20));
    this.kbVoices.delete(m);
    this.kbStack = (this.kbStack || []).filter((x) => x !== m);
    // monophonique : relâcher la 2e touche fait revenir la première
    if (this.voice.id === 'omni1' && this.kbStack.length) { const back = this.kbStack.pop(); this.keyOn(back); }
  }

  // ───────────────────────────── batterie (synthèse analogique) ──
  _noiseBuf() {
    const c = this.ctx, b = c.createBuffer(1, c.sampleRate * 2, c.sampleRate), d = b.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    return b;
  }

  drum(name, t = this.ctx.currentTime, vel = 1, dest = this.bus.drums) {
    const c = this.ctx, cl = this.p.classic;
    const out = c.createGain(); out.gain.value = vel * (cl ? 1.8 : 1); out.connect(dest);
    // Classic = la vraie boîte à rythmes de l'OM-84 (enregistrée)
    const real = cl && OM84_DRUM[name];
    if (real && this._om84Hit('om84-drums', real[(this._rr = (this._rr || 0) + 1) % real.length], t, out, 1.75)) return;
    const noise = (dur, type, f, q, a, decay, hp) => {
      const s = c.createBufferSource(); s.buffer = this.noise; s.playbackRate.value = 0.9 + Math.random() * 0.2;
      const fl = c.createBiquadFilter(); fl.type = type; fl.frequency.value = f; fl.Q.value = q;
      const g = c.createGain(); g.gain.setValueAtTime(a, t); g.gain.setTargetAtTime(0, t + 0.001, decay);
      let n = s.connect(fl);
      if (hp) { const h = c.createBiquadFilter(); h.type = 'highpass'; h.frequency.value = hp; n = n.connect(h); }
      n.connect(g).connect(out); s.start(t, Math.random()); s.stop(t + dur);
    };
    const tone = (f0, f1, sweep, a, decay, type = 'sine', dur = 1) => {
      const o = c.createOscillator(); o.type = type;
      o.frequency.setValueAtTime(f0, t); o.frequency.exponentialRampToValueAtTime(f1, t + sweep);
      const g = c.createGain(); g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(a, t + 0.001); g.gain.setTargetAtTime(0, t + 0.002, decay);
      o.connect(g).connect(out); o.start(t); o.stop(t + dur);
    };
    const metal = (decay, a, hp = 7000) => {
      // 6 oscillateurs carrés désaccordés (cymbales analogiques)
      const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 10000; bp.Q.value = 0.8;
      const h = c.createBiquadFilter(); h.type = 'highpass'; h.frequency.value = hp;
      const g = c.createGain(); g.gain.setValueAtTime(a, t); g.gain.setTargetAtTime(0, t + 0.001, decay);
      bp.connect(h).connect(g).connect(out);
      for (const f of [205.3, 304.4, 369.6, 522.7, 540, 800]) { const o = c.createOscillator(); o.type = 'square'; o.frequency.value = f * (cl ? 1.6 : 1.9); o.connect(bp); o.start(t); o.stop(t + decay * 8 + 0.05); }
    };
    switch (name) {
      case 'kick': cl ? tone(122, 86, 0.012, 1.0, 0.014, 'sine', 0.4) : (tone(150, 45, 0.07, 1.15, 0.16), tone(1200, 200, 0.01, 0.25, 0.004)); break;
      case 'kick808': tone(90, 41, 0.12, 1.2, 0.5, 'sine', 3); break;
      case 'snare': if (cl) { tone(281, 265, 0.012, 0.22, 0.0065, 'sine', 0.2); noise(0.2, 'highpass', 5000, 0.6, 0.2, 0.0065); } else { tone(240, 170, 0.04, 0.55, 0.06, 'triangle'); noise(0.4, 'highpass', 1800, 0.5, 0.75, 0.09); } break;
      case 'ghost': noise(0.15, 'highpass', 2500, 0.5, 0.18, 0.04); break;
      case 'clap': for (const dt of [0, 0.011, 0.022]) { const s = t + dt; const g = c.createGain(); g.gain.setValueAtTime(0.6, s); g.gain.setTargetAtTime(0, s, dt === 0.022 ? 0.07 : 0.008); const b = c.createBufferSource(); b.buffer = this.noise; const f = c.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 1300; f.Q.value = 1.2; b.connect(f).connect(g).connect(out); b.start(s, Math.random()); b.stop(s + 0.4); } break;
      case 'hat': cl ? noise(0.1, 'bandpass', 12500, 1.2, 0.5, 0.0065) : metal(0.025, 0.4); break;
      case 'hatO': cl ? noise(0.4, 'bandpass', 12500, 1.2, 0.45, 0.03) : metal(0.2, 0.32); break;
      case 'hatF': metal(0.02, 0.22, 8000); break;
      case 'ride': metal(0.35, 0.18, 4500); tone(3200, 3100, 0.1, 0.03, 0.4); break;
      case 'cymbal': metal(0.7, 0.3, 3500); noise(2, 'highpass', 6000, 0.5, 0.15, 0.6); break;
      case 'rim': tone(1700, 1600, 0.01, 0.4, 0.008, 'triangle'); noise(0.05, 'bandpass', 3000, 2, 0.25, 0.006); break;
      case 'clave': tone(2050, 2045, 0.02, 0.6, cl ? 0.005 : 0.02); break;
      case 'shaker': noise(0.1, 'highpass', 6500, 0.5, 0.22, 0.02); break;
      case 'tamb': metal(0.08, 0.2, 7500); noise(0.2, 'highpass', 7000, 0.6, 0.2, 0.05); break;
      case 'tomH': tone(260, 190, 0.08, 0.8, 0.12); break;
      case 'tomL': tone(170, 120, 0.08, 0.8, 0.15); break;
      case 'tomF': tone(115, 80, 0.1, 0.85, 0.18); break;
      case 'conga': tone(380, 330, 0.03, 0.7, 0.07); break;
      default: break;
    }
  }

  // ───────────────────────────── séquenceur ──
  startRhythm() {
    if (!this.ctx || this.running) return;
    this.running = true;
    this.step = 0; this.bar = 0;
    this.nextT = this.ctx.currentTime + 0.06;
    this.curPat = PAT[this.p.rhythm];
    this._timer = setInterval(() => this._sched(), 25);
    this._sched();
    this.dispatchEvent(new Event('rhythm'));
  }

  stopRhythm() {
    clearInterval(this._timer); this._timer = null;
    this.running = false;
    this.dispatchEvent(new Event('rhythm'));
  }

  _sched() {
    const c = this.ctx;
    while (this.nextT < c.currentTime + 0.12) {
      const P = this.curPat;
      const n = P.sub * P.beats;
      const i = this.step;
      const dt = 60 / this.bpm / P.sub;
      // léger balancement pour le funk et le hip hop
      const sw = (this.p.rhythm === 'funk' || this.p.rhythm === 'hiphop') && P.sub === 4 && i % 2 ? dt * 0.12 : 0;
      this._playStep(P, i, this.nextT + sw, dt);
      if (i % P.sub === 0) this.dispatchEvent(new CustomEvent('beat', { detail: { beat: i / P.sub, bar: this.bar, t: this.nextT } }));
      this.nextT += dt;
      this.step++;
      if (this.step >= n) { this.step = 0; this.bar++; this.curPat = PAT[this.p.rhythm]; } // changement de rythme : à la mesure suivante
    }
  }

  _playStep(P, i, t, dt) {
    const hit = (str, name, vel = 1) => {
      const ch = str?.[i];
      if (!ch || ch === '.') return;
      this.drum(name, t, ch === 'X' ? vel * 1.15 : ch === 'g' ? vel * 0.35 : ch === 'x' && name.startsWith('hat') ? vel * 0.75 : vel);
    };
    const hh = this.p.rhythm === 'hiphop';
    hit(P.kick, hh ? 'kick808' : 'kick'); hit(P.snare, 'snare'); hit(P.clap, 'clap', 0.8);
    hit(P.hat, 'hat'); hit(P.hatO, 'hatO'); hit(P.hatF, 'hatF'); hit(P.ride, 'ride', 0.8);
    hit(P.rim, 'rim'); hit(P.shaker, 'shaker', 0.8);
    // accompagnement automatique
    if (!this.p.auto || !this.chord || this.p.keyboard) return;
    const b = P.bass?.[i];
    if (b && b !== '.') this._bassNote(this._bassMidi(b === 'L' ? 'R' : b, this.bar), t, false, b === 'L' ? dt * 4 : dt * 1.6, b === 'L');
    const cc = P.chord?.[i];
    if (cc && cc !== '.') for (const m of this._chordVoicing()) this._organ(m, t, this.bus.chord, 0.11, false, cc === 'C' ? dt * 10 : dt * 1.4);
  }
}
