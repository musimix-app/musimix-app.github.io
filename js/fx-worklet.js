// MusiMix — effets qui demandent un calcul échantillon par échantillon (AudioWorklet) :
//  • « mmx-tune » : autotune (détection de hauteur YIN + TD-PSOLA, qui garde le timbre de la voix),
//    avec correction sur la gamme du morceau, vitesse réglable (naturel → robot), décalage et voix d'harmonie ;
//  • « mmx-dyn »  : porte de bruit (souffle du micro entre les phrases) et dé-esseur (« s » qui sifflent).

/* global sampleRate, registerProcessor, AudioWorkletProcessor */

const SCALES = {
  major: [0, 2, 4, 5, 7, 9, 11],
  minor: [0, 2, 3, 5, 7, 8, 10],
  chrom: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
  penta: [0, 2, 4, 7, 9],
  pentam: [0, 3, 5, 7, 10],
};

// ─────────────────────────────────────────────────────────────── autotune ──

const CAP = 1 << 15;          // tampons circulaires (≈ 0,7 s)
const MASK = CAP - 1;
const DEC = 4;                // décimation pour la détection de hauteur
const FMIN = 80, FMAX = 1050; // voix de basse → soprano (et sifflements)

class Tune extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.sr = sampleRate;
    this.x = new Float32Array(CAP);         // entrée mono
    this.y = [new Float32Array(CAP), new Float32Array(CAP)]; // sortie : voix corrigée, harmonie
    this.w = [new Float32Array(CAP), new Float32Array(CAP)]; // somme des fenêtres
    this.pos = 0;                            // nb d'échantillons écrits (absolu)
    this.pmax = Math.ceil(this.sr / FMIN);
    this.L = 3 * this.pmax + 256;            // latence (≈ 40 ms, compensée par le lecteur)
    // détection (signal décimé)
    this.dcap = CAP / DEC;
    this.xd = new Float32Array(this.dcap);
    this.dpos = 0; this.acc = 0; this.accN = 0;
    this.maxLag = Math.ceil(this.sr / DEC / FMIN);
    this.minLag = Math.max(2, Math.floor(this.sr / DEC / FMAX));
    this.W = Math.ceil(this.maxLag * 2);
    this.dbuf = new Float32Array(this.maxLag + 2);
    this.sinceAna = 0;
    this.hist = [];                          // { t, f } (f = 0 : non voisé)
    this.med = [0, 0, 0];
    // marques d'analyse et de synthèse
    this.uP = Math.round(this.sr * 0.005);
    this.amark = 0;
    this.marks = [];                         // { p, P, f }
    this.syn = [{ t: 0, cur: 0, init: false }, { t: 0, cur: 0, init: false }];
    // réglages
    this.o = { key: 0, scale: 'major', strength: 1, speed: 0.04, shift: 0, harm: 0, harmMix: 0.5, mix: 1, hum: 0, harmOnly: false, ...(options?.processorOptions?.init || {}) };
    this.port.onmessage = (e) => { Object.assign(this.o, e.data || {}); if (e.data?.reset) this.reset(); };
    this.port.postMessage({ latency: this.L / this.sr });
    this.rnd = 0; this.rndT = 0;
  }

  reset() {
    this.y.forEach((a) => a.fill(0)); this.w.forEach((a) => a.fill(0));
    this.marks = []; this.hist = [];
    this.amark = this.pos; this.syn.forEach((s) => { s.t = this.pos; s.init = false; });
  }

  // ── détection de hauteur (YIN) sur la fin du signal décimé
  analyse() {
    const { xd, dcap, W, maxLag, minLag, dbuf } = this;
    const end = this.dpos;
    const start = end - W - maxLag;
    if (start < 0) return;
    let e = 0;
    for (let j = 0; j < W; j++) { const v = xd[(start + j) % dcap]; e += v * v; }
    const tCenter = (end - (W + maxLag) / 2) * DEC;
    let f = 0;
    if (e / W > 2e-6) {
      dbuf[0] = 1;
      let run = 0, best = -1;
      for (let tau = 1; tau <= maxLag; tau++) {
        let s = 0;
        for (let j = 0; j < W; j++) { const d = xd[(start + j) % dcap] - xd[(start + j + tau) % dcap]; s += d * d; }
        run += s;
        dbuf[tau] = run > 0 ? (s * tau) / run : 1;
      }
      // seuil adaptatif : le premier creux proche du meilleur (évite de tomber une octave trop bas)
      let gmin = 1;
      for (let tau = minLag; tau < maxLag; tau++) if (dbuf[tau] < gmin) gmin = dbuf[tau];
      const th = Math.max(0.14, gmin + 0.08);
      for (let tau = minLag; tau < maxLag; tau++) {
        if (dbuf[tau] < th) { while (tau + 1 < maxLag && dbuf[tau + 1] < dbuf[tau]) tau++; best = tau; break; }
      }
      if (best < 0) { // pas de creux net : on prend le minimum s'il reste crédible
        let m = 1;
        for (let tau = minLag; tau < maxLag; tau++) if (dbuf[tau] < m) { m = dbuf[tau]; best = tau; }
        if (m > 0.3) best = -1;
      }
      if (best > 0) {
        const a = dbuf[best - 1], b = dbuf[best], c = dbuf[best + 1] ?? b;
        const den = a - 2 * b + c;
        const tau = best + (den ? (0.5 * (a - c)) / den : 0);
        f = this.sr / (tau * DEC);
      }
    }
    // médiane sur 3 mesures : supprime les sauts d'octave isolés
    this.med.shift(); this.med.push(f);
    const v = this.med.filter((z) => z > 0);
    let fm = 0;
    if (v.length >= 2) { v.sort((p, q) => p - q); fm = v.length === 3 ? v[1] : (Math.abs(v[0] - v[1]) / v[0] < 0.06 ? v[1] : f); }
    if (f === 0) fm = 0;
    this.hist.push({ t: tCenter, f: fm });
    if (this.hist.length > 64) this.hist.shift();
  }

  freqAt(t) {
    const h = this.hist;
    if (!h.length) return 0;
    let best = h[0];
    for (let i = 1; i < h.length; i++) if (Math.abs(h[i].t - t) < Math.abs(best.t - t)) best = h[i];
    return Math.abs(best.t - t) < this.sr * 0.05 ? best.f : 0;
  }

  // note visée (en demi-tons MIDI, peut être fractionnaire)
  target(m, harm) {
    const o = this.o;
    const sc = SCALES[o.scale] || SCALES.major;
    const rel = m - o.key;
    const oct = Math.floor(rel / 12);
    let bestN = 0, bestD = 99, bestI = 0;
    for (let k = -1; k <= 1; k++) {
      for (let i = 0; i < sc.length; i++) {
        const n = (oct + k) * 12 + sc[i];
        const d = Math.abs(n - rel);
        if (d < bestD) { bestD = d; bestN = n; bestI = i + (oct + k) * sc.length; }
      }
    }
    if (!harm) return o.key + rel + (bestN - rel) * o.strength;
    // harmonie : degrés de la gamme au-dessus (3 = tierce, 5 = quinte), ou octave (12/-12)
    if (harm === 12 || harm === -12) return o.key + bestN + harm;
    if (o.scale === 'chrom') return o.key + bestN + ({ 3: 4, 5: 7, 6: 9, '-3': -3 }[harm] ?? 4);
    const steps = harm === 5 ? 4 : harm === 6 ? 5 : harm === -3 ? -2 : 2;
    const j = bestI + steps;
    const n = Math.floor(j / sc.length) * 12 + sc[((j % sc.length) + sc.length) % sc.length];
    return o.key + n;
  }

  synth(k) {
    const s = this.syn[k];
    const o = this.o;
    const ms0 = this.marks;
    if (!ms0.length) return;
    const limit = ms0[ms0.length - 1].p;
    if (!s.init) { s.t = Math.max(this.pos - this.L + 64, 0); s.init = true; }
    const y = this.y[k], w = this.w[k], x = this.x;
    while (s.t <= limit) {
      // marque d'analyse la plus proche
      const ms = this.marks;
      if (!ms.length) break;
      let mk = ms[0];
      for (let i = 1; i < ms.length; i++) if (Math.abs(ms[i].p - s.t) < Math.abs(mk.p - s.t)) mk = ms[i];
      if (mk.p + mk.P > this.pos) break;
      const P = mk.P;
      let r = 1, amp = 1;
      if (mk.f > 0) {
        const m = 69 + 12 * Math.log2(mk.f / 440);
        let tgt = this.target(m, k ? o.harm : 0) - m + o.shift;
        if (!k && o.hum) tgt += this.rnd * o.hum;
        const dt = P / this.sr;
        const a = o.speed <= 0.001 ? 1 : 1 - Math.exp(-dt / o.speed);
        if (Math.abs(tgt - s.cur) > 2.5 && o.speed > 0.001) s.cur = tgt - Math.sign(tgt - s.cur) * 2.5; // pas de long glissando à l'attaque
        s.cur += (tgt - s.cur) * a;
        r = Math.pow(2, s.cur / 12);
      } else {
        // non voisé : consonnes et souffle inchangés (pas d'harmonie)
        s.cur *= 0.5;
        if (k) amp = 0;
      }
      const ts = Math.round(s.t);
      if (amp) {
        const c = mk.p;
        const n2 = 2 * P;
        for (let i = 0; i < n2; i++) {
          const win = 0.5 - 0.5 * Math.cos((Math.PI * 2 * (i + 0.5)) / n2);
          const ai = (c - P + i) & MASK, oi = (ts - P + i) & MASK;
          y[oi] += x[ai] * win; w[oi] += win;
        }
      } else {
        const n2 = 2 * P;
        for (let i = 0; i < n2; i++) { const oi = (ts - P + i) & MASK; w[oi] += 0.5 - 0.5 * Math.cos((Math.PI * 2 * (i + 0.5)) / n2); }
      }
      s.t += P / r;
    }
  }

  process(inputs, outputs) {
    const inp = inputs[0], out = outputs[0];
    const n = out[0].length;
    const x = this.x;
    const nc = inp.length;
    for (let i = 0; i < n; i++) {
      let v = 0;
      for (let c = 0; c < nc; c++) v += inp[c][i];
      v = nc ? v / nc : 0;
      x[(this.pos + i) & MASK] = v;
      this.acc += v; this.accN++;
      if (this.accN === DEC) { this.xd[this.dpos % this.dcap] = this.acc / DEC; this.dpos++; this.acc = 0; this.accN = 0; }
    }
    this.pos += n;
    this.sinceAna += n;
    if (this.sinceAna >= 384) { this.sinceAna = 0; this.analyse(); }
    // « humain » : petite dérive lente aléatoire
    this.rndT += n;
    if (this.rndT > this.sr * 0.25) { this.rndT = 0; this.rnd = this.rnd * 0.6 + (Math.random() - 0.5) * 0.4; }
    // marques d'analyse
    while (this.amark + this.pmax < this.pos) {
      const f = this.freqAt(this.amark);
      const P = f > 0 ? Math.max(8, Math.round(this.sr / f)) : this.uP;
      this.marks.push({ p: this.amark, P, f });
      this.amark += P;
      while (this.marks.length > 40) this.marks.shift();
    }
    const o = this.o;
    const harmOn = !!o.harm && o.harmMix > 0;
    this.synth(0);
    if (harmOn) this.synth(1);
    const y0 = this.y[0], w0 = this.w[0], y1 = this.y[1], w1 = this.w[1];
    const rp = this.pos - n - this.L;
    for (let i = 0; i < n; i++) {
      const j = (rp + i) & MASK;
      const dry = rp + i >= 0 ? x[j] : 0;
      const wet = w0[j] > 0.25 ? y0[j] / w0[j] : y0[j] * w0[j] * 16;
      let h = 0;
      if (harmOn) h = (w1[j] > 0.25 ? y1[j] / w1[j] : y1[j] * w1[j] * 16) * o.harmMix;
      y0[j] = 0; w0[j] = 0; y1[j] = 0; w1[j] = 0;
      const v = o.harmOnly ? h : dry * (1 - o.mix) + (wet + h) * o.mix;
      for (let c = 0; c < out.length; c++) out[c][i] = v;
    }
    return true;
  }
}
registerProcessor('mmx-tune', Tune);

// ───────────────────────────────────────────────── porte de bruit + dé-esseur ──

class Biquad {
  constructor() { this.b0 = 1; this.b1 = 0; this.b2 = 0; this.a1 = 0; this.a2 = 0; this.z1 = 0; this.z2 = 0; }
  hp(f, q, sr) {
    const w = (2 * Math.PI * f) / sr, c = Math.cos(w), al = Math.sin(w) / (2 * q), a0 = 1 + al;
    this.b0 = (1 + c) / 2 / a0; this.b1 = -(1 + c) / a0; this.b2 = (1 + c) / 2 / a0; this.a1 = (-2 * c) / a0; this.a2 = (1 - al) / a0;
  }
  run(x) { const y = this.b0 * x + this.z1; this.z1 = this.b1 * x - this.a1 * y + this.z2; this.z2 = this.b2 * x - this.a2 * y; return y; }
}

class Dyn extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.sr = sampleRate;
    this.o = { gate: false, gateThr: -50, gateRange: -40, deess: 0, deessF: 6500, ...(options?.processorOptions?.init || {}) };
    this.hp = [new Biquad(), new Biquad()];
    this.hp2 = [new Biquad(), new Biquad()];
    this.setF(this.o.deessF || 6500);
    this.env = 0; this.gg = 1; this.open = false; this.hold = 0;
    this.hfE = 0; this.fullE = 0; this.dg = 1;
    this.port.onmessage = (e) => { Object.assign(this.o, e.data || {}); if (e.data?.deessF) this.setF(e.data.deessF); };
    const ms = (t) => Math.exp(-1 / (this.sr * t / 1000));
    this.kA = ms(0.5); this.kR = ms(60); this.kGo = ms(1.5); this.kGc = ms(120);
    this.kDa = ms(0.4); this.kDr = ms(45); this.kE = ms(3);
    this.red = 0; this.tick = 0;
  }
  setF(f) { this.hp.forEach((h) => h.hp(f, 0.707, this.sr)); this.hp2.forEach((h) => h.hp(f, 0.707, this.sr)); }
  process(inputs, outputs) {
    const inp = inputs[0], out = outputs[0];
    const n = out[0].length;
    const nc = Math.max(1, inp.length);
    const o = this.o;
    const thr = Math.pow(10, o.gateThr / 20), thrC = thr * 0.6, floor = Math.pow(10, o.gateRange / 20);
    const holdN = this.sr * 0.06;
    const deess = o.deess;
    const q0 = 0.55 - 0.35 * deess;
    let minDg = 1;
    for (let i = 0; i < n; i++) {
      let pk = 0;
      for (let c = 0; c < nc; c++) { const v = inp[c]?.[i] || 0; if (Math.abs(v) > pk) pk = Math.abs(v); }
      // porte
      let gate = 1;
      if (o.gate) {
        this.env = pk > this.env ? pk + (this.env - pk) * this.kA : pk + (this.env - pk) * this.kR;
        if (this.env > thr) { this.open = true; this.hold = holdN; } else if (this.env < thrC) { if (this.hold > 0) this.hold--; else this.open = false; }
        const tg = this.open ? 1 : floor;
        this.gg = tg + (this.gg - tg) * (tg > this.gg ? this.kGo : this.kGc);
        gate = this.gg;
      }
      // dé-esseur : la bande aiguë est baissée seulement quand elle domine (les « s »)
      let hfv = [0, 0], g = 1;
      if (deess > 0) {
        let hf = 0, full = 0;
        for (let c = 0; c < Math.min(nc, 2); c++) {
          const v = inp[c]?.[i] || 0;
          const h = this.hp2[c].run(this.hp[c].run(v));
          hfv[c] = h; hf += h * h; full += v * v;
        }
        this.hfE = hf + (this.hfE - hf) * this.kE; this.fullE = full + (this.fullE - full) * this.kE;
        const q = Math.sqrt(this.hfE / (this.fullE + 1e-12));
        let tg = 1;
        if (q > q0 && this.hfE > 1e-6) tg = Math.max(0.12, Math.pow(q0 / q, 1 + 2 * deess));
        this.dg = tg + (this.dg - tg) * (tg < this.dg ? this.kDa : this.kDr);
        g = this.dg;
        if (g < minDg) minDg = g;
      }
      for (let c = 0; c < out.length; c++) {
        const ci = Math.min(c, nc - 1);
        const v = inp[ci]?.[i] || 0;
        const s = deess > 0 ? v - hfv[Math.min(ci, 1)] * (1 - g) : v;
        out[c][i] = s * gate;
      }
    }
    if (++this.tick % 12 === 0) this.port.postMessage({ gateOpen: this.open || !o.gate, deessDb: 20 * Math.log10(minDg) });
    return true;
  }
}
registerProcessor('mmx-dyn', Dyn);
