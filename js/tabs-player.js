// MusiMix — tablatures : lecture avec la banque de sons MusiMix (vrais enregistrements), à la place du petit
// synthétiseur d'alphaTab. alphaTab calcule les notes (nuances, bends, glissés, étouffés, reprises…), MusiMix les joue.

import { sharedBank, instrumentForProgram, INSTRUMENTS, DRUM_KITS } from './keys/sounds.js';

/** Styles de guitare électrique : la vraie guitare claire de la banque, passée dans un ampli ou un effet. */
export const STYLES = [
  { id: 'eguitar:jazz', name: 'Électrique jazz (feutrée)' },
  { id: 'eguitar:chorus', name: 'Électrique avec chorus' },
  { id: 'eguitar:crunch', name: 'Électrique crunch (blues, rock)' },
  { id: 'eguitar:lead', name: 'Électrique solo (saturée, écho)' },
];
/**
 * Saturation réglable, de 0 (son clair) à 10. Le réglage s'écrit après le son : « distguitar@8 ».
 * La valeur de départ redonne le son tel quel, sans rien ajouter.
 */
const SAT = { eguitar: 0, 'eguitar:crunch': 5, 'eguitar:lead': 5, distguitar: 5 };
/** Réglage d'un son : { base, v, def }, ou null s'il n'a pas de saturation. */
export function satOf(snd) { const [base, v] = (snd || '').split('@'); return base in SAT ? { base, v: v === undefined ? SAT[base] : Math.max(0, Math.min(10, +v || 0)), def: SAT[base] } : null; }
export const withSat = (base, v) => (+v === SAT[base] ? base : `${base}@${+v}`);
/** Force d'attaque de l'ampli pour chaque réglage. */
const drive = { eguitar: (v) => 1.2 * 1.52 ** v, 'eguitar:crunch': (v) => 9 * 1.5 ** (v - 5), 'eguitar:lead': (v) => 40 * 1.5 ** (v - 5), distguitar: (v) => (v < 5 ? 40 * 2.1 ** (v - 5) : 1.6 * 1.7 ** (v - 5)) };
/** Volume de sortie mesuré pour que chaque réglage sonne aussi fort que le son de départ (0 à 10). */
const LEVEL = { eguitar: [0.1, 0.501, 0.339, 0.24, 0.18, 0.138, 0.112, 0.093, 0.082, 0.074, 0.069], 'eguitar:crunch': [0.841, 0.562, 0.394, 0.279, 0.207, 0.1, 0.129, 0.108, 0.093, 0.085, 0.078], 'eguitar:lead': [0.232, 0.182, 0.15, 0.129, 0.115, 0.1, 0.099, 0.094, 0.092, 0.089, 0.089], distguitar: [1.531, 0.741, 0.398, 0.243, 0.168, 0.089, 0.335, 0.224, 0.17, 0.136, 0.12] };
/** Sous 5, la guitare saturée ne peut pas être « désaturée » : c'est la vraie guitare claire dans un ampli moins poussé. */
const bankId = (snd) => { const s = satOf(snd); return s?.base === 'distguitar' && s.v < 5 ? 'eguitar' : snd.split(/[:@]/)[0]; };

/** Sons proposés pour une piste : [{ group, items: [{ id, name }] }]. */
export function soundChoices(drum) {
  if (drum) return [{ group: 'Batteries', items: DRUM_KITS }];
  const G = new Map();
  for (const i of INSTRUMENTS) (G.get(i.group) || G.set(i.group, []).get(i.group)).push(i);
  G.get('Guitares').push(...STYLES);
  // guitares et basses d'abord : c'est ce qu'on change le plus sur une tablature
  return [...G].map(([group, items]) => ({ group, items })).sort((a, b) => ['Basses', 'Guitares'].indexOf(b.group) - ['Basses', 'Guitares'].indexOf(a.group));
}
/** Curseur de saturation (vide si le son n'en a pas) ; attr : repère pour l'écran. */
export function satSlider(snd, attr) {
  const s = satOf(snd); if (!s) return '';
  return `<label class="tabp-sat"><span>Saturation <output>${s.v}</output></span><input type="range" min="0" max="10" step="1" value="${s.v}" ${attr}></label>`;
}
const known = (id, drum) => soundChoices(drum).some((g) => g.items.some((i) => i.id === (id || '').split('@')[0]));

/** Branche l'effet d'un style entre `a` et `b` ; retourne de quoi l'arrêter. */
function styleFx(c, snd, a, b) {
  const sat = satOf(snd), set = sat && sat.v !== sat.def, style = (snd || '').split('@')[0].split(':')[1], k = set ? drive[sat.base](sat.v) : 0, lev = set ? LEVEL[sat.base][sat.v] ?? 0.1 : 0;
  const N = [], osc = [], add = (n) => (N.push(n), n);
  const gain = (v) => { const g = add(c.createGain()); g.gain.value = v; return g; };
  const eq = (type, f, q = 0.7, db = 0) => { const n = add(c.createBiquadFilter()); n.type = type; n.frequency.value = f; n.Q.value = q; n.gain.value = db; return n; };
  const chain = (...x) => { x.reduce((p, n) => (p.connect(n), n)); return x[x.length - 1]; };
  const amp = (k) => { // lampe : écrête en douceur, un peu plus d'un côté que de l'autre
    const n = add(c.createWaveShaper()), y = new Float32Array(2049);
    for (let i = 0; i < y.length; i++) { const x = (i / 1024 - 1) * k; y[i] = Math.tanh(x + 0.18) - Math.tanh(0.18); }
    n.curve = y; n.oversample = '4x'; return n;
  };
  if (set && sat.base === 'distguitar' && sat.v > 5) chain(a, eq('highpass', 80), gain(1), amp(k), eq('highpass', 70), eq('lowpass', 6500, 0.6), gain(lev), b);
  else if (set && style !== 'lead') chain(a, eq('highpass', 110), gain(1), amp(k), eq('highpass', 70), eq('peaking', 2400, 0.8, 3), eq('lowpass', 4600, 0.8), eq('lowpass', 5600, 0.6), gain(lev), b);
  else if (style === 'jazz') chain(a, eq('lowshelf', 220, 0.7, 2.5), eq('lowpass', 1700, 0.6), gain(0.92), b);
  else if (style === 'chorus') {
    chain(a, gain(0.6), b);
    for (const [t, f, p] of [[0.012, 0.7, -0.8], [0.017, 0.93, 0.8]]) {
      const d = add(c.createDelay(0.1)), o = c.createOscillator(), m = gain(0.0022), s = add(c.createStereoPanner());
      d.delayTime.value = t; o.frequency.value = f; o.connect(m).connect(d.delayTime); o.start(); osc.push(o); s.pan.value = p;
      chain(a, d, gain(0.41), s, b);
    }
  } else if (style === 'crunch') chain(a, eq('highpass', 110), gain(1), amp(9), eq('highpass', 70), eq('peaking', 2400, 0.8, 3), eq('lowpass', 4600, 0.8), eq('lowpass', 5600, 0.6), gain(0.16), b);
  else if (style === 'lead') {
    const o = chain(a, eq('highpass', 140), eq('peaking', 800, 0.7, 5), gain(1), amp(set ? k : 40), eq('highpass', 90), eq('lowpass', 4200, 0.8), eq('lowpass', 5200, 0.6), gain(set ? lev : 0.105));
    o.connect(b);
    const d = add(c.createDelay(1)), fb = gain(0.32), w = gain(0.24); d.delayTime.value = 0.36;
    o.connect(d).connect(w).connect(b); chain(d, eq('lowpass', 2600), fb, d);
  } else a.connect(b);
  return () => { for (const o of osc) o.stop(); a.disconnect(); for (const n of N) n.disconnect(); };
}

const lower = (a, t) => { let lo = 0, hi = a.length; while (lo < hi) { const m = (lo + hi) >> 1; if (a[m].t < t) lo = m + 1; else hi = m; } return lo; };

/** Partition → { notes: [{ t, d, pitch, vel, tr, prog, drum, bends }], bars: [{ t, e, index, start }], beats: [{ t, one }], end } (secondes à vitesse normale). */
/** Bruit du doigt sur la corde, pour une note étouffée. */
const HISS = 0.3;

/**
 * alphaTab ne donne que des hauteurs et des durées : on retrouve ici la façon de jouer chaque note (art), pour lui donner son vrai son.
 * 'dead' : corde étouffée ; 'palm' : palm mute (durée écrite rendue) ; 'ham' : hammer-on ou pull-off (sans attaque).
 */
function tagPlaying(score, bars, notes, sec) {
  const W = new Map(); // « piste:hauteur » → [{ a, z, art, d }]
  for (const m of bars) for (const t of score.tracks) for (const s of t.staves) {
    if (s.isPercussion) continue;
    for (const v of s.bars[m.index]?.voices || []) for (const b of v.beats) for (const n of b.notes) {
      const art = n.isDead ? 'dead' : n.isPalmMute ? 'palm' : n.isHammerPullDestination ? 'ham' : ''; if (!art) continue;
      const k = `${t.index}:${n.calculateRealValue(true, true)}`, a = m.start + b.playbackStart; (W.get(k) || W.set(k, []).get(k)).push({ a: sec(a), z: sec(a + b.playbackDuration), art });
    }
  }
  if (W.size) for (const n of notes) {
    if (n.drum) continue; let best = null;
    for (const w of W.get(`${n.tr}:${n.pitch}`) || []) if (n.t > w.a - 0.02 && n.t < w.z - 0.005 && (!best || w.a > best.a)) best = w;
    if (best) { n.art = best.art; if (n.art === 'palm') n.d = Math.max(n.d, (best.z - n.t) * 0.95); }
  }
}

export function scoreEvents(AT, score) {
  const file = new AT.midi.MidiFile(), gen = new AT.midi.MidiFileGenerator(score, new AT.Settings(), new AT.midi.AlphaSynthMidiFileHandler(file, true));
  gen.generate();
  const T = AT.midi.MidiEventType, evs = [...file.events].map((e, i) => [e, i]).sort((a, b) => a[0].tick - b[0].tick || a[1] - b[1]).map((x) => x[0]);
  // ticks → secondes
  const tempo = [{ tick: 0, t: 0, bpm: score.tempo || 120 }], div = file.division || 960;
  for (const e of evs) if (e.type === T.TempoChange) {
    const l = tempo[tempo.length - 1], t = l.t + ((e.tick - l.tick) / div) * (60 / l.bpm);
    if (e.tick === l.tick) l.bpm = e.beatsPerMinute; else tempo.push({ tick: e.tick, t, bpm: e.beatsPerMinute });
  }
  const sec = (tick) => { let lo = 0, hi = tempo.length - 1; while (lo < hi) { const m = (lo + hi + 1) >> 1; if (tempo[m].tick <= tick) lo = m; else hi = m - 1; } const l = tempo[lo]; return l.t + ((tick - l.tick) / div) * (60 / l.bpm); };
  const notes = [], open = new Map(), prog = {}, bend = {}, live = {};
  for (const e of evs) {
    const ch = e.channel, t = sec(e.tick);
    if (e.type === T.ProgramChange) prog[ch] = e.program;
    else if (e.type === T.PitchBend) {
      const s = ((e.value - 8192) / 8192) * 16; // plage de bend d’alphaTab : ±16 demi-tons
      if (s !== (bend[ch] ?? 0)) { bend[ch] = s; for (const n of live[ch] || []) n.bends.push([t, s]); }
    } else if (e.type === T.NoteOn && e.noteVelocity > 0) {
      const n = { t, d: 0.2, pitch: e.noteKey, vel: Math.min(1, e.noteVelocity / 127), tr: e.track, prog: prog[ch] ?? 0, drum: ch === 9, bends: bend[ch] ? [[t, bend[ch]]] : [] };
      notes.push(n); (live[ch] ||= new Set()).add(n);
      const k = `${ch}:${e.noteKey}`; (open.get(k) || open.set(k, []).get(k)).push(n);
    } else if (e.type === T.NoteOff || e.type === T.NoteOn) {
      const n = open.get(`${ch}:${e.noteKey}`)?.shift();
      if (n) { n.d = Math.max(0.03, t - n.t); live[ch].delete(n); }
    }
  }
  notes.sort((a, b) => a.t - b.t);
  const bars = gen.tickLookup.masterBars.map((m) => ({ t: sec(m.start), e: sec(m.end), index: m.masterBar.index, start: m.start, end: m.end, mb: m.masterBar }));
  tagPlaying(score, bars, notes, sec);
  const beats = [];
  for (const b of bars) {
    const step = (div * 4) / b.mb.timeSignatureDenominator;
    for (let k = b.start, i = 0; k < b.end - 1; k += step, i++) beats.push({ t: sec(k), one: i === 0 });
  }
  return { notes, bars, beats, end: Math.max(bars.at(-1)?.e || 0, 0.1) };
}

/** Petite pièce : lie les instruments entre eux (très discret). */
function room(ctx) {
  const len = Math.round(ctx.sampleRate * 1.1), b = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let c = 0; c < 2; c++) {
    const d = b.getChannelData(c); let y = 0;
    for (let i = 0; i < len; i++) { const k = 0.25 + 0.6 * (i / len); y = y * k + (Math.random() * 2 - 1) * (1 - k); d[i] = i < 400 ? 0 : y * Math.exp((-6.2 * i) / len); }
  }
  const n = ctx.createConvolver(); n.buffer = b; return n;
}

export class TabPlayer extends EventTarget {
  /** picks : { n° de piste : son choisi } ; sans choix, le son demandé par le fichier. */
  constructor(data, score, picks = {}, ctx = null) {
    super();
    this.data = data;
    this.speed = 1; this.playing = false; this.pos = 0; this.loop = false; this.range = null; this.metro = false; this.count = false;
    this.voices = []; this.segs = [];
    const AC = window.AudioContext || window.webkitAudioContext, c = this.ctx = ctx || new AC({ latencyHint: 'interactive' });
    this.out = c.createGain(); this.out.gain.value = 1.5;
    const lim = c.createDynamicsCompressor(); lim.threshold.value = -5; lim.knee.value = 6; lim.ratio.value = 10; lim.attack.value = 0.002; lim.release.value = 0.16;
    this.out.connect(lim).connect(c.destination);
    this.rev = room(c); const rg = c.createGain(); rg.gain.value = 0.5; this.rev.connect(rg).connect(this.out);
    this.click = c.createGain(); this.click.gain.value = 0.5; this.click.connect(c.destination);
    this.mix = score.tracks.map((t) => {
      const g = c.createGain(), p = c.createStereoPanner?.(), i = t.playbackInfo, bass = i.program >= 32 && i.program <= 39;
      if (p) { p.pan.value = Math.max(-1, Math.min(1, ((i.balance ?? 8) - 8) / 8)); g.connect(p); }
      const o = p || g, s = c.createGain(); s.gain.value = bass ? 0.03 : t.staves[0]?.isPercussion ? 0.1 : 0.16;
      o.connect(this.out); o.connect(s).connect(this.rev);
      return { g, in: c.createGain(), base: ((i.volume ?? 13) / 13) ** 1.4, v: 1, m: !!i.isMute, s: !!i.isSolo };
    });
    this.mix.forEach((x, i) => {
      x.drum = !!score.tracks[i].staves[0]?.isPercussion; x.prog = score.tracks[i].playbackInfo.program;
      this.usePick(i, known(picks[i], x.drum) ? picks[i] : null);
    });
    this.applyMix();
  }

  /** Son demandé par le fichier pour une piste. */
  fileSound(i) { const x = this.mix[i]; return x.drum ? this.kit : instrumentForProgram(x.prog); }
  sound(n) { const x = this.mix[n.tr]; return n.drum ? (x?.drum && x.pick) || this.kit : (!x?.drum && x?.pick) || instrumentForProgram(n.prog); }
  get ids() { return [...new Set(this.data.notes.map((n) => bankId(this.sound(n))))]; }

  usePick(i, id) {
    const x = this.mix[i];
    x.pick = id || null; x.off?.(); x.off = styleFx(this.ctx, id || '', x.in, x.g);
  }

  /** Change le son d'une piste, même en pleine lecture : l'ancien continue jusqu'à ce que le nouveau soit chargé. */
  async setSound(i, id) {
    const x = this.mix[i], tok = x.tok = {}, bank = sharedBank(), want = id ? [bankId(id)] : [...new Set(this.data.notes.filter((n) => n.tr === i).map((n) => (n.drum ? this.kit : instrumentForProgram(n.prog))))];
    await this.fetchSounds(want);
    if (x.tok !== tok || this.dead) return false; // un autre choix est passé devant
    if (!want.every((k) => bank.ready(k))) throw new Error('Son non chargé : vérifie la connexion (première fois seulement).');
    this.usePick(i, id); return true;
  }

  /** Attend les premières notes de chaque son (le reste continue d'arriver). */
  async fetchSounds(ids, tick = () => {}) {
    const bank = sharedBank();
    for (const id of ids) if (!bank.ready(id) && bank.get(id)?.complete) bank.loading.delete(id); // échec précédent : on réessaie
    const all = Promise.all(ids.map((id) => bank.load(id).catch(() => null)));
    tick();
    for (;;) {
      const done = await Promise.race([all.then(() => true), new Promise((r) => setTimeout(r, 200))]);
      tick();
      if (done || ids.every((id) => bank.ready(id))) return;
    }
  }

  get kit() { try { return localStorage.getItem('mmx-kit-sounds') === 'drums-rock' ? 'drums-rock' : 'drums'; } catch { return 'drums'; } }
  get end() { return this.data.end; }

  /** Charge les sons ; prêt dès que chaque instrument a ses premières notes. */
  async load(onProgress = () => {}) {
    const bank = sharedBank(), ids = this.ids;
    await this.fetchSounds(ids, () => onProgress(ids.filter((id) => bank.ready(id)).length, ids.length));
    if (ids.length && !ids.some((id) => bank.ready(id))) throw new Error('Sons non chargés : vérifie la connexion (première fois seulement).');
  }

  setTrack(i, patch) { Object.assign(this.mix[i], patch); this.applyMix(); }
  applyMix() {
    const solo = this.mix.some((x) => x.s), t = this.ctx.currentTime;
    for (const x of this.mix) x.g.gain.setTargetAtTime((solo ? x.s && !x.m : !x.m) ? x.base * x.v ** 1.5 : 0, t, 0.015);
  }

  /** Position entendue en ce moment (s, à vitesse normale). */
  get position() {
    if (!this.playing) return this.pos;
    const t = this.ctx.currentTime - (this.ctx.outputLatency || this.ctx.baseLatency || 0);
    let s = this.segs[0];
    for (const x of this.segs) if (x.ct <= t) s = x;
    return s ? Math.max(s.from, Math.min(this.stopAt(), s.from + (t - s.ct) * this.speed)) : this.pos;
  }

  startAt() { return this.range ? this.range.a : 0; }
  stopAt() { return this.range ? this.range.b : this.end; }

  async play() {
    if (this.playing) return;
    await this.ctx.resume();
    if (this.pos >= this.stopAt() - 0.02 || this.pos < this.startAt() - 0.02) this.pos = this.startAt();
    let ct = this.ctx.currentTime + 0.08;
    if (this.count) { // une mesure de clics avant de partir
      const B = this.data.beats, i = Math.max(0, lower(B, this.pos + 0.01) - 1); let a = i; while (a > 0 && !B[a].one) a--;
      let z = a + 1; while (z < B.length && !B[z].one) z++;
      const n = z - a, per = ((B[z]?.t ?? this.end) - B[a].t) / n / this.speed;
      for (let k = 0; k < n; k++) this.tick(ct + k * per, k === 0);
      ct += n * per;
    }
    this.playing = true;
    this.segs = [{ ct, from: this.pos }];
    this.cue(this.pos, ct);
    this.timer = setInterval(() => this.schedule(), 60);
    this.schedule(); this.frame();
    this.dispatchEvent(new Event('state'));
  }

  cue(pos, ct) { this.sp = pos; this.st = ct; this.ni = lower(this.data.notes, pos - 0.001); this.bi = lower(this.data.beats, pos - 0.001); }

  pause() {
    if (!this.playing) return;
    this.pos = this.position; this.playing = false;
    clearInterval(this.timer); cancelAnimationFrame(this.raf); this.cut();
    this.dispatchEvent(new Event('state')); this.dispatchEvent(new Event('pos'));
  }

  toggle() { return this.playing ? this.pause() : this.play(); }

  cut() {
    const t = this.ctx.currentTime;
    for (const v of this.voices) { try { v.g.gain.cancelScheduledValues(t); v.g.gain.setTargetAtTime(0, t, 0.03); v.src.stop(t + 0.25); } catch { /* */ } }
    this.voices = [];
  }

  /** Repart d'une position (saut, vitesse) sans décompte. */
  seek(t) {
    this.pos = Math.max(0, Math.min(this.end - 0.01, t));
    if (this.playing) { this.cut(); const ct = this.ctx.currentTime + 0.05; this.segs = [{ ct, from: this.pos }]; this.cue(this.pos, ct); this.schedule(); }
    this.dispatchEvent(new Event('pos'));
  }

  setSpeed(v) { const p = this.position; this.speed = v; if (this.playing) this.seek(p); }
  setRange(r) { this.range = r; if (r) this.seek(r.a); }

  tick(when, one) {
    const c = this.ctx, o = c.createOscillator(), g = c.createGain();
    o.type = 'triangle'; o.frequency.value = one ? 1760 : 1175;
    g.gain.setValueAtTime(0, when); g.gain.linearRampToValueAtTime(one ? 0.9 : 0.55, when + 0.002); g.gain.exponentialRampToValueAtTime(0.0001, when + 0.06);
    o.connect(g).connect(this.click); o.start(when); o.stop(when + 0.08);
    this.voices.push({ src: o, g, end: when + 0.08 });
  }

  /** Programme les 0,3 prochaines secondes (boucle comprise). */
  schedule() {
    if (!this.playing) return;
    const c = this.ctx, H = c.currentTime + (document.hidden ? 1.5 : 0.3), { notes, beats } = this.data;
    for (let guard = 0; guard < 50; guard++) {
      const stop = this.stopAt(), until = Math.min(stop, this.sp + Math.max(0, H - this.st) * this.speed), at = (t) => this.st + (t - this.sp) / this.speed;
      while (this.ni < notes.length && notes[this.ni].t < until) this.note(notes[this.ni], at(notes[this.ni++].t), stop);
      while (this.bi < beats.length && beats[this.bi].t < until) { const b = beats[this.bi++]; if (this.metro) this.tick(Math.max(c.currentTime, at(b.t)), b.one); }
      this.st = at(until); this.sp = until;
      if (until < stop) break;
      if (!this.loop || stop - this.startAt() < 0.05) { this.endCt = this.st; break; }
      this.cue(this.startAt(), this.st); this.segs.push({ ct: this.st, from: this.startAt() });
    }
    const now = c.currentTime;
    if (this.voices.length > 80) this.voices = this.voices.filter((v) => !v.done && v.end > now);
    while (this.segs.length > 2 && this.segs[1].ct < now - 1) this.segs.shift();
  }

  /** Entrée d'une note étouffée, en palm mute ou liée : filtre et enveloppe de la corde sous la main. */
  muted(n, dest, when) {
    const c = this.ctx, bass = n.prog >= 32 && n.prog <= 39, g = c.createGain(), f = c.createBiquadFilter(); f.type = 'lowpass'; g.connect(f); f.connect(dest);
    if (n.art === 'ham') { f.frequency.value = 20000; g.gain.setValueAtTime(0.25, when); g.gain.linearRampToValueAtTime(1, when + 0.018); return g; } // pas de coup de médiator
    if (n.art === 'palm') {
      // la main au chevalet : aigus coupés, corde qui s'éteint vite (un peu moins dans le grave)
      f.frequency.setValueAtTime(bass ? 1100 : 2200, when); f.frequency.setTargetAtTime(bass ? 330 : 620, when, 0.035); f.Q.value = 0.9;
      g.gain.setValueAtTime(1.35, when); g.gain.setTargetAtTime(0, when + 0.02, bass ? 0.13 : 0.1); return g;
    }
    // corde étouffée : un « tchac » presque sans hauteur
    f.frequency.value = bass ? 620 : 1500; f.Q.value = 0.8; g.gain.setValueAtTime(1.9, when); g.gain.setTargetAtTime(0, when + 0.006, 0.014);
    if (!this._hiss) { const b = this._hiss = c.createBuffer(1, Math.round(c.sampleRate * 0.12), c.sampleRate), d = b.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; }
    const s = c.createBufferSource(), p = c.createBiquadFilter(), h = c.createGain(); s.buffer = this._hiss; p.type = 'bandpass'; p.frequency.value = bass ? 850 : 2100; p.Q.value = 0.9;
    h.gain.setValueAtTime(HISS * (0.35 + 0.65 * n.vel), when); h.gain.setTargetAtTime(0, when + 0.004, 0.013); s.connect(p); p.connect(h); h.connect(dest); s.start(when); s.stop(when + 0.12);
    return g;
  }

  note(n, when, stop) {
    const c = this.ctx, bank = sharedBank(), snd = this.sound(n), inst = bank.get(bankId(snd)), dest = this.mix[n.tr]?.in;
    if (!inst?.zones?.length || !dest || when < c.currentTime - 0.05) return;
    when = Math.max(c.currentTime, when);
    const v = inst.noteOn(c, n.art ? this.muted(n, dest, when) : dest, n.pitch, n.vel, when);
    // guitare saturée : enregistrée plus fort que les autres
    if (v && bankId(snd) === 'distguitar') { v.amp *= 0.6; v.g.gain.setValueAtTime(v.amp, when); }
    if (!v) return;
    if (!n.drum) {
      // bends, vibratos et glissés : la hauteur suit la courbe calculée par alphaTab
      if (n.bends.length) { const r = v.src.playbackRate.value; for (const [t, s] of n.bends) v.src.playbackRate.setValueAtTime(r * 2 ** (s / 12), when + Math.max(0, t - n.t) / this.speed); }
      inst.noteOff(c, v, when + Math.min(n.d, Math.max(0.03, stop - n.t)) / this.speed, dest);
    }
    this.voices.push(v);
  }

  frame() {
    if (!this.playing) return;
    this.raf = requestAnimationFrame(() => this.frame());
    this.dispatchEvent(new Event('pos'));
    if (!this.loop && this.position >= this.stopAt() - 0.005) {
      this.playing = false; clearInterval(this.timer); cancelAnimationFrame(this.raf); this.pos = this.startAt(); // les dernières notes finissent de résonner
      this.dispatchEvent(new Event('state')); this.dispatchEvent(new Event('pos'));
    }
  }

  destroy() { this.dead = true; this.playing = false; clearInterval(this.timer); cancelAnimationFrame(this.raf); this.cut(); this.ctx.close?.().catch(() => {}); }
}

/** Le morceau entier en WAV (stéréo, 44,1 kHz), calculé hors temps réel avec les mêmes sons et le même mixage. */
export async function renderWav(data, score, picks = {}) {
  if (data.end > 900) throw new Error('morceau trop long pour un export audio (15 minutes au plus)');
  const OAC = window.OfflineAudioContext || window.webkitOfflineAudioContext, c = new OAC(2, Math.ceil((data.end + 2.5) * 44100), 44100), pl = new TabPlayer(data, score, picks, c), bank = sharedBank();
  await pl.load(); await Promise.all(pl.ids.map((id) => bank.load(id).catch(() => null)));
  for (const n of data.notes) pl.note(n, n.t + 0.06, Infinity);
  const b = await c.startRendering(), { encodeWav } = await import('./wav.js');
  return encodeWav([b.getChannelData(0), b.getChannelData(1)], 44100, 16);
}
