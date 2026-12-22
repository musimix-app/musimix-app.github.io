// MusiMix — tablatures : lecture avec la banque de sons MusiMix (vrais enregistrements), à la place du petit
// synthétiseur d'alphaTab. alphaTab calcule les notes (nuances, bends, glissés, étouffés, reprises…), MusiMix les joue.

import { sharedBank, instrumentForProgram } from './keys/sounds.js';

const lower = (a, t) => { let lo = 0, hi = a.length; while (lo < hi) { const m = (lo + hi) >> 1; if (a[m].t < t) lo = m + 1; else hi = m; } return lo; };

/** Partition → { notes: [{ t, d, pitch, vel, tr, prog, drum, bends }], bars: [{ t, e, index, start }], beats: [{ t, one }], end } (secondes à vitesse normale). */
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
  constructor(data, score) {
    super();
    this.data = data;
    this.speed = 1; this.playing = false; this.pos = 0; this.loop = false; this.range = null; this.metro = false; this.count = false;
    this.voices = []; this.segs = [];
    const AC = window.AudioContext || window.webkitAudioContext, c = this.ctx = new AC({ latencyHint: 'interactive' });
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
      const dist = i.program === 29 || i.program === 30; // guitare saturée : enregistrée plus fort que les autres
      return { g, base: ((i.volume ?? 13) / 13) ** 1.4 * (dist ? 0.6 : 1), v: 1, m: !!i.isMute, s: !!i.isSolo };
    });
    this.applyMix();
    this.ids = [...new Set(data.notes.map((n) => (n.drum ? this.kit : instrumentForProgram(n.prog))))];
  }

  get kit() { try { return localStorage.getItem('mmx-kit-sounds') === 'drums-rock' ? 'drums-rock' : 'drums'; } catch { return 'drums'; } }
  get end() { return this.data.end; }

  /** Charge les sons ; prêt dès que chaque instrument a ses premières notes. */
  async load(onProgress = () => {}) {
    const bank = sharedBank(), all = Promise.all(this.ids.map((id) => bank.load(id).catch(() => null)));
    const tick = () => onProgress(this.ids.filter((id) => bank.ready(id)).length, this.ids.length);
    tick();
    for (;;) {
      const done = await Promise.race([all.then(() => true), new Promise((r) => setTimeout(r, 200))]);
      tick();
      if (done || this.ids.every((id) => bank.ready(id))) break;
    }
    if (this.ids.length && !this.ids.some((id) => bank.ready(id))) throw new Error('Sons non chargés : vérifie la connexion (première fois seulement).');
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

  note(n, when, stop) {
    const c = this.ctx, bank = sharedBank(), inst = bank.get(n.drum ? this.kit : instrumentForProgram(n.prog)), dest = this.mix[n.tr]?.g;
    if (!inst?.zones?.length || !dest || when < c.currentTime - 0.05) return;
    when = Math.max(c.currentTime, when);
    const v = inst.noteOn(c, dest, n.pitch, n.vel, when);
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

  destroy() { this.playing = false; clearInterval(this.timer); cancelAnimationFrame(this.raf); this.cut(); this.ctx.close().catch(() => {}); }
}
