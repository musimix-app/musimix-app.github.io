// MusiMix — accords joués en direct, calés sur la lecture (comme le métronome).
// Rien n'est préparé à l'avance : on peut changer de style (plaqués, arpèges, rythmiques) à tout moment,
// le morceau continue et le nouveau style part dès la note suivante.

import { sharedBank, instrumentForProgram } from './keys/sounds.js';

const lowerBound = (a, t) => { let lo = 0, hi = a.length; while (lo < hi) { const m = (lo + hi) >> 1; if (a[m].t < t) lo = m + 1; else hi = m; } return lo; };

/**
 * Retard entre ce que le lecteur annonce et le son qui sort vraiment : on compare l'enveloppe d'attaques
 * écoutée en sortie (tap : [[heure audio, valeur]…]) à celle du morceau lui-même (ref), décalée de L.
 * Corrélation sur plusieurs secondes : les accents, les breaks, les grattés rendent le pic unique
 * (au contraire d'une grille de temps, où un décalage d'une double-croche donne presque le même score).
 * map : [[heure audio, temps du morceau, vitesse]…]. Retourne { lag, conf } ou null.
 */
export function estimateLag(tap, map, ref, { lo = -0.05, hi = 0.4, step = 0.004 } = {}) {
  if (!tap?.length || !map?.length || !ref?.env?.length) return null;
  const song = (ct) => {
    let lo2 = 0, hi2 = map.length - 1;
    while (hi2 - lo2 > 1) { const m = (lo2 + hi2) >> 1; if (map[m][0] <= ct) lo2 = m; else hi2 = m; }
    const r = Math.abs(map[lo2][0] - ct) <= Math.abs(map[hi2][0] - ct) ? map[lo2] : map[hi2];
    if (Math.abs(r[0] - ct) > 0.5) return null;
    return r[1] + (ct - r[0]) * r[2];
  };
  const refAt = (t) => {
    const f = (t - ref.t0) / ref.dt, i = Math.floor(f);
    if (i < 1 || i >= ref.env.length - 2) return null;
    // max sur ±1 trame : tolère les petites différences de fenêtre
    return Math.max(ref.env[i - 1], ref.env[i], ref.env[i + 1], ref.env[i + 2]);
  };
  // sous-échantillonnage du tap à ~5 ms
  const T = tap.filter((_, i) => i % 1 === 0);
  const tv = T.map((r) => r[1]);
  const mT = tv.reduce((a, b) => a + b, 0) / tv.length;
  let sT = 0; for (const v of tv) sT += (v - mT) ** 2; sT = Math.sqrt(sT) || 1e-9;
  const res = [];
  for (let L = lo; L <= hi + 1e-9; L += step) {
    const rv = new Array(T.length);
    let ok = 0;
    for (let i = 0; i < T.length; i++) { const st = song(T[i][0] - L); const v = st == null ? null : refAt(st); rv[i] = v; if (v != null) ok++; }
    if (ok < T.length * 0.8) { res.push([L, -1]); continue; }
    let mR = 0, n = 0; for (const v of rv) if (v != null) { mR += v; n++; } mR /= n;
    let num = 0, sR = 0;
    for (let i = 0; i < T.length; i++) if (rv[i] != null) { num += (tv[i] - mT) * (rv[i] - mR); sR += (rv[i] - mR) ** 2; }
    res.push([L, num / (sT * (Math.sqrt(sR) || 1e-9))]);
  }
  let best = res[0];
  for (const r of res) if (r[1] > best[1]) best = r;
  // deuxième meilleur pic, à plus de 40 ms : le pic doit nettement dépasser
  let second = -1;
  for (const r of res) if (Math.abs(r[0] - best[0]) > 0.04 && r[1] > second) second = r[1];
  return { lag: best[0], conf: best[1], margin: best[1] - second };
}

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
    this._env = []; this._envC = []; this._map = []; this._cnt = 0;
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
      const mute = c.createGain(); mute.gain.value = 0; mute.connect(c.destination);
      const mk = (src0) => { const nd = new AudioWorkletNode(c, 'mmx-tap', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] }); src0.connect(nd); nd.connect(mute); return nd; };
      // 1) le son du morceau (sans les accords)
      const node = mk(e.masterGain);
      this._node = node;
      node.port.onmessage = (ev) => {
        if (!this.on || !e.playing) { this._env = []; this._envC = []; return; }
        const d = ev.data;
        for (let k = 0; k < d.length; k += 2) this._env.push([d[k], d[k + 1]]);
        if (this._env.length > 2600) this._env.splice(0, this._env.length - 2600); // ~14 s
        ++this._cnt;
        if (!this.locked && this._cnt % 6 === 0) this._measure(); // toutes les ~2 s, jusqu'à une mesure stable
      };
    } catch (err) { console.warn('Mesure du retard des accords indisponible', err); }
  }

  _measure() {
    if (!this.ref || this._env.length < 1500 || this._map.length < 50) return;
    const r = estimateLag(this._env.slice(-1500), this._map, this.ref);
    if (r) console.info('[accords joués] mesure du retard', Math.round(r.lag * 1000), 'ms · corrélation', r.conf.toFixed(2), '· marge', r.margin.toFixed(2));
    if (!r || r.conf < 0.1 || r.margin < 0.05) return; // pas net (passage calme, pistes coupées) : on ne touche à rien
    this.lags.push(r.lag);
    if (this.lags.length < 4) return;
    // on n'applique qu'une mesure stable (4 d'affilée à ±12 ms), puis on n'y touche plus
    const L4 = this.lags.slice(-4).sort((x, y) => x - y);
    if (L4[3] - L4[0] > 0.024) { if (this.lags.length > 12) this.lags.shift(); return; }
    const m = Math.round(((L4[1] + L4[2]) / 2) * 1000) / 1000;
    this.locked = true;
    if (Math.abs(m - this.autoLag) > 0.006) this.autoLag = m;
    console.info('[accords joués] retard retenu', Math.round(this.autoLag * 1000), 'ms');
    this.onLag?.(this.autoLag);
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
