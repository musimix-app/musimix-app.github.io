// MusiMix Piano — notes jouées reconnues dans le son (piano branché en audio, Zoom R20, micro).
// Plusieurs notes à la fois : pour chaque note possible, on additionne l'énergie de ses harmoniques
// (crible harmonique), on garde la plus forte, on retire ses harmoniques du spectre, et on recommence.
// Les attaques (début des notes) viennent d'une analyse courte, plus réactive.
// Code sans dépendance au navigateur : le même tourne dans l'appli et dans les tests.

import FFT from '../vendor/unblend/vendor/fft.js';

const LO = 28, HI = 103; // Mi1 à Sol7 : le gros des notes d'un piano
const hz = (m) => 440 * 2 ** ((m - 69) / 12);

export class NoteDetector {
  /**
   * @param {number} sr fréquence d'échantillonnage
   * @param {object} o réglages : sens (0..1, sensibilité), poly (notes max à la fois)
   */
  constructor(sr, o = {}) {
    this.sr = sr;
    this.o = { sens: 0.5, poly: 6, rel: 0.25, ...o };
    // analyse longue (hauteur) et courte (attaques)
    this.NL = sr > 30000 ? 8192 : 4096;
    this.NS = this.NL / 4;
    this.hop = this.NL / 16; // ~11 ms à 48 kHz
    this.fl = new FFT(this.NL); this.fs = new FFT(this.NS);
    this.inL = new Float64Array(this.NL); this.outL = this.fl.createComplexArray();
    this.inS = new Float64Array(this.NS); this.outS = this.fs.createComplexArray();
    this.wL = hann(this.NL); this.wS = hann(this.NS);
    this.buf = new Float32Array(this.NL); this.fill = 0; this.pending = 0;
    this.M = new Float32Array(this.NL / 2); this.R = new Float32Array(this.NL / 2);
    this.noise = null; // souffle de l'entrée, appris en continu (bin par bin)
    this.absMin = (this.NL / 8192) * 4; // ~ −55 dBFS : en dessous, ce n'est pas une note jouée
    this.prevS = new Float32Array(this.NS / 2);
    this.flux = []; this.level = 1e-4; this.frame = 0;
    this.active = new Map(); // note → { peak, s, low, since, harm }
    this.seen = new Map();   // note → nombre de trames où elle est candidate
    this.prevHarm = new Map();
    this.ended = new Map(); // note → fin récente (une note qui revient sans attaque n'est pas rejouée)
    // bandes de chaque harmonique de chaque note (bins de l'analyse longue)
    this.bands = new Map();
    for (let m = LO; m <= HI; m++) {
      const f0 = hz(m), B = m < 50 ? 0.00025 : m < 75 ? 0.0004 : 0.0009, list = [];
      for (let h = 1; h <= 10; h++) {
        const f = h * f0 * Math.sqrt(1 + B * h * h);
        if (f > Math.min(sr / 2 - 200, 6500)) break;
        const tol = h === 1 ? 0.03 : 0.035; // ±35-40 centièmes
        const a = Math.max(1, Math.floor((f * 2 ** -tol * this.NL) / sr)), b = Math.ceil((f * 2 ** tol * this.NL) / sr);
        list.push([a, b, h]);
      }
      this.bands.set(m, list);
    }
    this.t = 0; // temps (s) du début de la prochaine trame
  }

  /** Ajoute des échantillons ; renvoie les événements { on|off, note, vel, t } (t = temps estimé de l'attaque, en s). */
  push(x) {
    const ev = [];
    let i = 0;
    while (i < x.length) {
      const n = Math.min(x.length - i, this.hop - this.pending);
      // décale le tampon et ajoute
      this.buf.copyWithin(0, n);
      this.buf.set(x.subarray(i, i + n), this.NL - n);
      i += n; this.pending += n; this.fill = Math.min(this.NL, this.fill + n);
      if (this.pending >= this.hop) { this.pending = 0; this.step(ev); }
    }
    return ev;
  }

  step(ev) {
    const { NL, NS, sr } = this;
    this.frame++;
    this.t += this.hop / sr;
    const now = this.t; // fin de la fenêtre
    // ── attaques : flux spectral sur la fenêtre courte (la plus récente)
    for (let k = 0; k < NS; k++) this.inS[k] = this.buf[NL - NS + k] * this.wS[k];
    this.fs.realTransform(this.outS, this.inS);
    let fx = 0, en = 0;
    for (let k = 2; k < NS / 2; k++) {
      const m = Math.log1p(80 * Math.hypot(this.outS[2 * k], this.outS[2 * k + 1]));
      const d = m - this.prevS[k]; if (d > 0) fx += d;
      this.prevS[k] = m; en += m;
    }
    this.flux.push(fx); if (this.flux.length > 40) this.flux.shift();
    const fl = this.flux, L = fl.length;
    const med = [...fl].sort((a, b) => a - b)[L >> 1] || 0;
    // pic d'attaque à la trame précédente (on attend la suivante pour savoir que c'est un pic)
    const onsetNow = L >= 3 && fl[L - 2] > fl[L - 3] && fl[L - 2] >= fl[L - 1] && fl[L - 2] > med * 1.5 + 0.5 + 2 * (1 - this.o.sens);
    if (onsetNow) this.lastOnset = { t: now - (NS / 2 + this.hop) / sr, f: this.frame - 1, h: fl[L - 2] };
    if (this.fill < NL) return;
    // ── hauteurs : spectre long, toutes les 2 trames
    if (this.frame % 2) return;
    for (let k = 0; k < NL; k++) this.inL[k] = this.buf[k] * this.wL[k];
    this.fl.realTransform(this.outL, this.inL);
    const M = this.M;
    if (!this.noise) this.noise = new Float32Array(NL / 2).fill(Infinity);
    const Nz = this.noise;
    let top = 0;
    for (let k = 0; k < NL / 2; k++) {
      const v = Math.hypot(this.outL[2 * k], this.outL[2 * k + 1]);
      // plancher de bruit : descend vite vers le minimum, remonte très lentement (le souffle, pas les notes)
      Nz[k] = v < Nz[k] ? v : Math.max(Nz[k] * 1.01, this.absMin * 0.05);
      const c = Math.max(0, v - 3 * Nz[k]);
      M[k] = c; if (c > top) top = c;
    }
    if (this.frame < 24) return; // ~0,25 s pour apprendre le souffle
    // silence : rien ne dépasse nettement le souffle → aucune note candidate
    let nAvg = 0, nc = 0;
    for (let k = 8; k < NL / 2 && (k * sr) / NL < 5000; k += 4) { nAvg += Nz[k]; nc++; }
    nAvg /= nc || 1;
    const gate = top > this.absMin && top > nAvg * (12 + 20 * (1 - this.o.sens));
    // silence (plus de touche ni de pédale) : signalé une fois, ~0,15 s après la fin du son
    if (gate) { this.quietF = 0; this.heard = true; }
    else if (++this.quietF === 7 && this.heard) { this.heard = false; ev.push({ silence: true, t: now }); }
    // niveau de référence qui suit doucement le volume (le grave de la P-95 comme un micro lointain)
    this.level = Math.max(top, this.level * 0.995, 1e-6);
    const floor = Math.max(this.level * (0.012 + 0.03 * (1 - this.o.sens)), nAvg * 3);
    const R = this.R; R.set(M);
    // seuls les vrais pics comptent (pas la pente d'une note voisine, à 10 Hz près dans le grave)
    const pk = this.pk || (this.pk = new Uint8Array(NL / 2));
    for (let k = 1; k < NL / 2 - 1; k++) pk[k] = M[k] > 0 && M[k] >= M[k - 1] && M[k] >= M[k + 1] ? 1 : 0;
    const amp = (m, S) => {
      const out = [];
      for (const [a, b, h] of this.bands.get(m)) { let v = 0; for (let k = a; k <= b; k++) if (pk[k] && S[k] > v) v = S[k]; out.push([v, h, a, b]); }
      return out;
    };
    const sal = (m, S) => {
      const hs = amp(m, S);
      let s = 0, best = 0;
      for (const [v, h] of hs) { const c = Math.max(0, v - floor); s += Math.pow(c, 0.7) / Math.pow(h, 0.55); if (v > best) best = v; }
      // la fondamentale (ou à défaut la 2e harmonique) doit être là : évite l'octave en dessous
      const f1 = hs[0]?.[0] || 0, f2 = hs[1]?.[0] || 0;
      if (m >= 40 && f1 < best * 0.12) s *= 0.25;
      else if (m < 40 && Math.max(f1, f2) < best * 0.15) s *= 0.3;
      // octave en dessous d'une vraie note : ses harmoniques impaires (1, 3, 5…) manquent
      let odd = 0, even = 0;
      for (const [v, h] of hs) { if (h > 8) break; if (h % 2) odd += v; else even += v; }
      if (even > 0 && odd < even * 0.35) s *= 0.2;
      // nombre d'harmoniques vraiment présentes
      let sup = 0; for (const [v] of hs) if (v > floor * 2.5) sup++;
      return { s, hs, sup, f1, best };
    };
    // harmonie entendue (énergie de chaque note Do..Si, toutes octaves) : une note qui en fait partie
    // est acceptée plus facilement dans un accord ; une note étrangère doit être nette
    const chroma = new Float32Array(12);
    for (let k = 2; k < NL / 2 && (k * sr) / NL < 2200; k++) {
      if (!pk[k] || M[k] < floor) continue;
      const f = (k * sr) / NL; if (f < 60) continue;
      const mm = 69 + 12 * Math.log2(f / 440), r = Math.round(mm);
      if (Math.abs(mm - r) > 0.3) continue;
      chroma[((r % 12) + 12) % 12] += Math.pow(M[k], 0.7) * (f < 500 ? 1.2 : 1);
    }
    const cmax = Math.max(...chroma, 1e-9);
    const ch = this.ch || (this.ch = new Float32Array(12));
    for (let c = 0; c < 12; c++) ch[c] = ch[c] * 0.5 + (chroma[c] / cmax) * 0.5;
    const inHarm = (m) => ch[m % 12] > 0.4 - 0.15 * this.o.sens;
    const found = [];
    let first = 0;
    const thr = Math.pow(this.level, 0.7) * (0.04 + 0.08 * (1 - this.o.sens));
    for (let it = 0; gate && it < this.o.poly; it++) {
      let bm = -1, bs = 0, bh = null;
      for (let m = LO; m <= HI; m++) {
        if (found.some((f) => f.m === m)) continue;
        const r = sal(m, R);
        if (it > 0) {
          const h = inHarm(m);
          // après la 1re note, ce qui reste doit ressembler à une vraie note (fondamentale + harmoniques)
          if (r.sup < Math.min(h ? 2 : 3, r.hs.length) || r.f1 < r.best * (h ? 0.15 : 0.3)) continue;
          if (r.s < first * (h ? this.o.rel * 0.35 : this.o.rel) || r.s < thr * (h ? 0.5 : 1)) continue;
        } else if (r.s < thr) continue;
        if (r.s > bs) { bs = r.s; bm = m; bh = r.hs; }
      }
      if (bm < 0) break;
      if (!first) first = bs;
      found.push({ m: bm, s: bs, hs: bh });
      // retire ses harmoniques du spectre restant
      // on ne retire que la part « attendue » de chaque harmonique (enveloppe lisse) : une harmonique
      // anormalement forte cache sans doute une autre note (l'octave, la quinte au-dessus) qu'on garde
      const vs = bh.map(([v]) => v);
      bh.forEach(([v, h, a, b], j) => {
        const nb = j === 0 ? (vs[1] ?? v) * 1.6 : j === vs.length - 1 ? vs[j - 1] : (vs[j - 1] + vs[j + 1]) / 2 * 1.25;
        const sm = Math.min(v, nb);
        const w = h > 4 ? 2 : 1;
        for (let k = Math.max(0, a - w); k <= b + w; k++) R[k] = Math.max(0, R[k] - sm * 1.05);
      });
    }
    // ── suivi dans le temps
    const lag = (NL / 2) / sr; // le centre de la fenêtre longue
    const cand = new Map(found.map((f) => [f.m, f]));
    for (const [m, f] of cand) this.seen.set(m, (this.seen.get(m) || 0) + 1);
    for (const m of [...this.seen.keys()]) if (!cand.has(m)) this.seen.delete(m);
    const recentOnset = this.lastOnset && this.frame - this.lastOnset.f <= 10; // ~0,1 s
    for (const [m, f] of cand) {
      const a = this.active.get(m);
      const h1 = f.hs.slice(0, 3).reduce((s, [v]) => s + v, 0);
      const ph = this.prevHarm.get(m) || 0;
      this.prevHarm.set(m, h1);
      if (!a) {
        // nouvelle note : vue deux fois de suite, ou une fois avec une attaque nette
        const back = now - (this.ended.get(m) ?? -9) < 0.35;
        if (this.seen.get(m) >= 3 && (!back || (recentOnset && this.lastOnset.t > this.ended.get(m) && h1 > ph * 1.4))) {
          const t = recentOnset ? this.lastOnset.t : now - lag;
          this.active.set(m, { peak: f.s, s: f.s, low: 0, t, h1, since: now, of: this.lastOnset?.f });
          ev.push({ on: true, note: m, vel: Math.min(1, 0.25 + 0.75 * Math.sqrt(f.s / (first || f.s))), t });
        }
      } else {
        // même note rejouée : attaque + ses harmoniques qui remontent nettement
        // (graves : plus strict, leurs harmoniques battent avec l'octave et font des faux départs)
        const lowN = m < 55;
        if (recentOnset && this.lastOnset.f !== a.of && h1 > ph * (lowN ? 2 : 1.4) && h1 > a.h1 * (lowN ? 0.85 : 0.55) && now - a.since > (lowN ? 0.18 : 0.12)) {
          ev.push({ off: true, note: m, t: this.lastOnset.t - 0.001 });
          a.t = this.lastOnset.t; a.peak = f.s; a.of = this.lastOnset.f; a.since = now;
          ev.push({ on: true, note: m, vel: Math.min(1, 0.25 + 0.75 * Math.sqrt(f.s / (first || f.s))), t: a.t });
        }
        a.s = f.s; a.low = 0; a.h1 = Math.max(a.h1 * 0.98, h1);
        if (f.s > a.peak) a.peak = f.s;
      }
    }
    // fin des notes : une note allumée reste tant que ses propres harmoniques sonnent encore
    // (pédale, son qui diminue), même si d'autres notes plus fortes sont arrivées
    for (const [m, a] of [...this.active]) {
      const own = amp(m, M).slice(0, 4).reduce((s, [v]) => s + Math.max(0, v - nAvg * 2), 0);
      a.own = own; a.ownPeak = Math.max(a.ownPeak || 0, own);
      const alive = own > a.ownPeak * (0.035 - 0.02 * this.o.sens) && own > nAvg * 6;
      if (cand.has(m) || alive) a.low = 0; else a.low++;
      if (a.low >= 4) { this.active.delete(m); this.ended.set(m, now); ev.push({ off: true, note: m, t: now - lag }); }
    }
  }

  reset() {
    const ev = [...this.active.keys()].map((m) => ({ off: true, note: m, t: this.t }));
    this.active.clear(); this.seen.clear(); this.prevHarm.clear();
    return ev;
  }
}

function hann(n) { return new Float32Array(n).map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n)); }
