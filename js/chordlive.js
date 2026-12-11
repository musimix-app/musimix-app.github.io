// MusiMix — accords joués en direct, calés sur la lecture (comme le métronome).
// Rien n'est préparé à l'avance : on peut changer de style (plaqués, arpèges, rythmiques) à tout moment,
// le morceau continue et le nouveau style part dès la note suivante.

import { sharedBank, instrumentForProgram } from './keys/sounds.js';

const lowerBound = (a, t) => { let lo = 0, hi = a.length; while (lo < hi) { const m = (lo + hi) >> 1; if (a[m].t < t) lo = m + 1; else hi = m; } return lo; };

export class ChordLive {
  constructor(engine) {
    this.engine = engine;
    this.on = false;
    this.notes = [];
    this.next = 0;          // prochaine note à programmer
    this.voices = [];
    this.vol = 0.8;
    this.out = null;
    this.offset = 0;        // s : réglage fin (+ = plus tard)
  }

  _ensureOut() {
    const e = this.engine, c = e.ctx;
    if (!c) return null;
    if (!this.out || this.out.context !== c) {
      this.out = c.createGain();
      this.out.gain.value = this.vol;
      this.out.connect(e.masterGain || c.destination);
    }
    return this.out;
  }

  setVolume(v) {
    this.vol = v;
    if (this.out) this.out.gain.setTargetAtTime(v, this.out.context.currentTime, 0.03);
  }

  /** Nouvelles notes (changement de style, d'instrument, d'accords) : le morceau ne s'arrête pas. */
  setNotes(notes) {
    this.notes = [...notes].sort((a, b) => a.t - b.t);
    const ids = [...new Set(this.notes.map((n) => instrumentForProgram(n.program ?? 0)))];
    this.ready = Promise.all(ids.map((id) => sharedBank().load(id).catch(() => null)));
    this.cut(0.12); // l'ancien style s'efface en douceur
    this.next = lowerBound(this.notes, this.engine.currentTime);
  }

  setOn(on) {
    this.on = on;
    if (!on) this.cut(0.15);
    this.next = lowerBound(this.notes, this.engine.currentTime);
  }

  /** Coupe ce qui sonne (pause, saut, changement). */
  cut(tc = 0.05) {
    const c = this.engine.ctx;
    if (c) {
      const t = c.currentTime;
      for (const v of this.voices) {
        try { v.g.gain.cancelScheduledValues(t); v.g.gain.setTargetAtTime(0, t, tc); v.src.stop(t + tc * 8); } catch { /* */ }
      }
    }
    this.voices = [];
  }

  /** Lecture repartie d'ailleurs (saut, vitesse, lecture). */
  reset() {
    this.cut(0.04);
    this.next = lowerBound(this.notes, this.engine.currentTime);
  }

  /** Appelé à chaque image pendant la lecture : programme les notes des 0,3 prochaines secondes. */
  schedule() {
    if (!this.on || !this.notes.length) return;
    const e = this.engine, c = e.ctx, out = this._ensureOut();
    if (!c || !out) return;
    const now = e.currentTime - this.offset, horizon = now + 0.3 * e.rate;
    const bank = sharedBank();
    // la musique passe par le changement de ton (léger retard) quand il est actif : on suit
    const lag = e.semitones ? (e.pitchLatency || 0) : 0;
    if (this.next < this.notes.length && this.notes[this.next].t < now - 0.5) this.next = lowerBound(this.notes, now - 0.02);
    while (this.next < this.notes.length && this.notes[this.next].t < horizon) {
      const n = this.notes[this.next++];
      if (n.t < now - 0.03) continue; // trop tard (onglet en arrière-plan…)
      const inst = bank.get(instrumentForProgram(n.program ?? 0));
      if (!inst?.zones?.length) continue;
      const when = c.currentTime + lag + (n.t - now) / e.rate;
      const v = inst.noteOn(c, out, n.pitch + (e.semitones || 0), n.vel ?? 0.6, when);
      if (!v) continue;
      inst.noteOff(c, v, when + n.d / e.rate);
      this.voices.push(v);
    }
    if (this.voices.length > 64) this.voices = this.voices.filter((v) => !v.done);
  }
}
