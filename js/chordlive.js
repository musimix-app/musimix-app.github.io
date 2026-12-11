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
    this.autoLag = 0;       // s : retard mesuré entre l'horloge du lecteur et le son réellement joué
    this.refBeats = [];     // temps du morceau (pour la mesure)
    this.lags = [];
    this._env = []; this._map = []; this._cnt = 0;
  }

  _ensureOut() {
    const e = this.engine, c = e.ctx;
    if (!c) return null;
    if (!this.out || this.out.context !== c) {
      // les accords ne passent pas par le changement de ton (on les transpose nous-mêmes) : ils vont
      // directement au limiteur, au volume général du lecteur
      this.out = c.createGain();
      this.out.gain.value = this.vol;
      this.out.connect(e.limiter || c.destination);
      this._tap(c);
    }
    const mg = e.masterGain?.gain.value ?? 1;
    if (Math.abs(mg - (this._mg ?? -1)) > 0.01) { this._mg = mg; this.out.gain.setTargetAtTime(this.vol * mg, c.currentTime, 0.05); }
    return this.out;
  }

  setVolume(v) {
    this.vol = v;
    if (this.out) this.out.gain.setTargetAtTime(v * (this.engine.masterGain?.gain.value ?? 1), this.out.context.currentTime, 0.03);
  }

  // ── mesure automatique du retard : on écoute le son du morceau tel qu'il sort vraiment (avant les accords),
  // on y repère les attaques, et on cherche le décalage qui les fait tomber sur les temps du morceau.
  async _tap(c) {
    const e = this.engine;
    if (!e.masterGain || !c.audioWorklet || this._tapCtx === c) return;
    this._tapCtx = c;
    try {
      // petit module : énergie des attaques par tranche de 256 échantillons, datée à l'échantillon près
      // (heure de rendu de l'horloge audio, la même que celle des notes programmées)
      const src = `class T extends AudioWorkletProcessor{constructor(){super();this.a=0;this.n=0;this.l=0;this.p=0;this.buf=[];this.t=0}
        process(i){const x=i[0];if(!x||!x.length)return true;const L=x[0],R=x[1]||L;if(this.n===0)this.t=currentTime;
        for(let k=0;k<L.length;k++){const v=L[k]+R[k],d=v-this.l;this.l=v;this.a+=d*d}this.n+=L.length;
        if(this.n>=256){const en=Math.sqrt(this.a/this.n);this.buf.push(this.t+this.n/2/sampleRate,Math.max(0,en-this.p));this.p=en;this.a=0;this.n=0;
        if(this.buf.length>=64){this.port.postMessage(this.buf);this.buf=[]}}return true}}registerProcessor('mmx-tap',T)`;
      const url = URL.createObjectURL(new Blob([src], { type: 'application/javascript' }));
      await c.audioWorklet.addModule(url);
      const node = new AudioWorkletNode(c, 'mmx-tap', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
      const mute = c.createGain(); mute.gain.value = 0;
      e.masterGain.connect(node); node.connect(mute).connect(c.destination);
      this._node = node;
      node.port.onmessage = (ev) => {
        if (!this.on || !e.playing) { this._env = []; return; }
        const d = ev.data;
        for (let k = 0; k < d.length; k += 2) this._env.push([d[k], d[k + 1]]);
        if (this._env.length > 2600) this._env.splice(0, this._env.length - 2600); // ~14 s
        if (!this.locked && ++this._cnt % 6 === 0) this._measure(); // toutes les ~2 s, jusqu'à une mesure stable
      };
    } catch (err) { console.warn('Mesure du retard des accords indisponible', err); }
  }

  _measure() {
    const env = this._env, map = this._map, B = this.refBeats;
    if (env.length < 1500 || map.length < 50 || B.length < 8) return;
    const t0 = env[0][0], dt = env[1][0] - env[0][0];
    const val = (ct) => { const k = Math.round((ct - t0) / dt); let m = 0; for (let j = k - 1; j <= k + 1; j++) if (env[j] && env[j][1] > m) m = env[j][1]; return m; };
    // temps du morceau → heure de l'horloge audio, d'après ce que le lecteur annonçait
    const pred = (bt) => { let best = null; for (const r of map) if (!best || Math.abs(r[1] - bt) < Math.abs(best[1] - bt)) best = r; return best && Math.abs(best[1] - bt) < 2 ? best[0] + (bt - best[1]) / best[2] : null; };
    const lo = env[0][0] + 0.5, hi = env[env.length - 1][0] - 0.6;
    const pts = B.map(pred).filter((x) => x != null && x > lo && x < hi);
    if (pts.length < 8) return;
    // retard plausible d'une sortie son : de 0 à 300 ms (pas plus : on tomberait sur le demi-temps d'à côté)
    let bestL = 0, bestS = -1; const sc = [];
    for (let L = -0.05; L <= 0.3; L += 0.005) { let s0 = 0; for (const p of pts) s0 += val(p + L); sc.push(s0); if (s0 > bestS) { bestS = s0; bestL = L; } }
    const med = [...sc].sort((x, y) => x - y)[sc.length >> 1] || 1e-9;
    if (bestS < 1.8 * med) return; // pas net (passage calme) : on ne touche à rien
    this.lags.push(bestL);
    if (this.lags.length < 5) return;
    // on ne change le réglage qu'une fois la mesure stable (5 mesures qui se tiennent à ±20 ms), puis on n'y touche plus
    const L5 = this.lags.slice(-5).sort((x, y) => x - y);
    if (L5[4] - L5[0] > 0.04) { if (this.lags.length > 12) this.lags.shift(); return; }
    const m = Math.round(L5[2] * 1000) / 1000;
    this.locked = true;
    if (Math.abs(m - this.autoLag) > 0.008) { this.autoLag = m; this.onLag?.(m); }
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
    if (this._map) this._map = [];
    if (this._env) this._env = [];
    this.next = lowerBound(this.notes, this.engine.currentTime);
  }

  /** Appelé à chaque image pendant la lecture : programme les notes des 0,3 prochaines secondes. */
  schedule() {
    if (!this.on || !this.notes.length) return;
    const e = this.engine, c = e.ctx, out = this._ensureOut();
    if (!c || !out) return;
    // heure audio ↔ temps du morceau (sert aussi à la mesure du retard)
    this._map.push([c.currentTime, e.currentTime, e.rate]);
    if (this._map.length > 900) this._map.splice(0, this._map.length - 900);
    const now = e.currentTime - this.offset - this.autoLag * e.rate, horizon = now + 0.3 * e.rate;
    const bank = sharedBank();
    const lag = 0; // le retard réel (changement de ton compris) est mesuré : autoLag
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
