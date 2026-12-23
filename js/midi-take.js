// MusiMix — prise au clavier MIDI pour l'éditeur de partitions : décompte, métronome, notes datées en tics de la partition.
// L'heure de chaque note est ramenée à ce qui est ENTENDU (retard de la sortie audio retiré), pour juger le rythme juste.

const Q = 960;

export class MidiTake extends EventTarget {
  /** pl : lecteur (clic et sons) ; doc : partition ; b0 : mesure de départ ; speed : vitesse d'écoute. */
  constructor(pl, doc, b0, speed = 1) { super(); this.pl = pl; this.doc = doc; this.b0 = b0; this.speed = speed; this.notes = []; this.open = new Map(); this.bars = []; }

  /** Mesure n° k de la prise : { t (s depuis le Go), abs (tics), cap, u (tics d'un clic), spt (s par tic) }. */
  bar(k) {
    while (this.bars.length <= k) {
      const d = this.doc, j = this.bars.length, b = Math.min(d.count - 1, this.b0 + j), m = d.d.masterbars[b], den = m.timesignaturedenominator, cap = (m.timesignaturenumerator * 4 * Q) / den;
      const p = this.bars[j - 1], spt = 60 / d.tempoAt(b) / this.speed / Q;
      this.bars.push({ t: p ? p.t + p.cap * p.spt : 0, abs: p ? p.abs + p.cap : 0, cap, spt, u: den === 8 && m.timesignaturenumerator % 3 === 0 ? 1440 : (4 * Q) / den });
    }
    return this.bars[k];
  }
  /** Secondes depuis le Go → tics. */
  tick(s) { if (s < 0) return s / this.bar(0).spt; let k = 0; while (this.bar(k).t + this.bar(k).cap * this.bar(k).spt <= s) k++; const x = this.bar(k); return x.abs + (s - x.t) / x.spt; }

  async start() {
    const c = this.pl.ctx; await c.resume();
    const f = this.bar(0), n = Math.max(2, Math.round(f.cap / f.u)); this.beats = n;
    this.go = c.currentTime + 0.2 + n * f.u * f.spt; this.nk = 0; this.nb = 0; this.nc = 0; this.on = true;
    this.timer = setInterval(() => this.run(), 40); this.run();
  }
  run() {
    const c = this.pl.ctx, until = c.currentTime + 0.25, f = this.bar(0);
    for (; this.nc < this.beats; this.nc++) { const t = this.go - (this.beats - this.nc) * f.u * f.spt; if (t > until) break; this.pl.tick(t, this.nc === 0); }
    for (;;) { const x = this.bar(this.nk), t = this.go + x.t + this.nb * x.u * x.spt; if (t > until) break; this.pl.tick(t, this.nb === 0); if (++this.nb * x.u >= x.cap - 1) { this.nb = 0; this.nk++; } }
    // affichage : décompte, puis mesure et temps
    const s = c.currentTime - this.late() - this.go; let e;
    if (s < 0) e = { count: Math.max(1, Math.min(this.beats, Math.ceil(-s / (f.u * f.spt)))) }; else { const tk = this.tick(s); let k = 0; while (this.bar(k + 1).abs <= tk) k++; e = { bar: k, beat: Math.floor((tk - this.bar(k).abs) / this.bar(k).u) + 1 }; }
    const key = JSON.stringify(e); if (key !== this._k) { this._k = key; this.dispatchEvent(new CustomEvent('step', { detail: e })); }
  }
  late() { const c = this.pl.ctx; return Math.min(0.5, c.outputLatency || c.baseLatency || 0); }
  /** Heure d'un message MIDI (performance.now) → secondes depuis le Go, telles qu'entendues. */
  at(ts) {
    const c = this.pl.ctx, now = performance.now(); if (!ts || Math.abs(now - ts) > 1000) ts = now;
    const o = c.getOutputTimestamp?.(); // instant de la sortie réellement entendu
    if (o?.performanceTime > 0 && Math.abs(now - o.performanceTime) < 1000 && Math.abs(c.currentTime - o.contextTime) < 1) return o.contextTime + (ts - o.performanceTime) / 1000 - this.go;
    return c.currentTime - this.late() + (ts - now) / 1000 - this.go;
  }
  down(p, ts) { if (!this.on) return; this.up(p, ts); const n = { p, t: this.tick(this.at(ts)), e: null }; this.open.set(p, n); this.notes.push(n); }
  up(p, ts) { const n = this.open.get(p); if (!n) return; n.e = Math.max(n.t + 30, this.tick(this.at(ts))); this.open.delete(p); }
  stop() {
    this.on = false; clearInterval(this.timer); const now = performance.now(); for (const p of [...this.open.keys()]) this.up(p, now);
    for (const v of this.pl.voices || []) if (v.src?.stop) { try { v.src.stop(); } catch { /* déjà fini */ } }
    return this.notes;
  }
}
