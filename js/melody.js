// MusiMix — mélodie du chant : hauteur de la voix tirée de la piste voix séparée (YIN, trames de 20 ms),
// courbe + notes, tessiture du chanteur et transposition conseillée.
// Le calcul se fait dans le navigateur, sans réseau : ~1 s par minute de morceau sur un PC.

import { decodeAt } from './wav.js';

export const HOP = 0.02;           // s entre deux points de la courbe
const SR = 8000;                    // la voix tient largement sous 4 kHz
const WIN = 400;                    // 50 ms
const FMIN = 70, FMAX = 1000;
const LO = 24;                      // codage de la courbe : 1 octet par trame, ¼ de demi-ton, Do0 … ~Ré#5+
const tick = () => new Promise((r) => setTimeout(r, 0));

const FR = ['Do', 'Do♯', 'Ré', 'Mi♭', 'Mi', 'Fa', 'Fa♯', 'Sol', 'La♭', 'La', 'Si♭', 'Si'];
/** Nom français d'une note MIDI (60 = Do3, convention française). */
export function noteFr(m, oct = true) {
  const r = Math.round(m);
  return FR[((r % 12) + 12) % 12] + (oct ? Math.floor(r / 12) - 2 : '');
}

/** Hauteur d'une trame (YIN) : midi (fractionnaire) ou 0. */
function yinFrame(x, o, cm, tauMin, tauMax, W) {
  let run = 0;
  cm[0] = 1;
  for (let tau = 1; tau <= tauMax + 1; tau++) {
    let s = 0;
    for (let i = 0; i < W; i++) { const d = x[o + i] - x[o + i + tau]; s += d * d; }
    run += s;
    cm[tau] = run ? (s * tau) / run : 1;
  }
  let tau = -1;
  for (let t = tauMin; t <= tauMax; t++) if (cm[t] < 0.15) { while (t + 1 <= tauMax && cm[t + 1] < cm[t]) t++; tau = t; break; }
  if (tau < 0) return 0;
  const a = cm[tau - 1], b = cm[tau], c = cm[tau + 1], den = a + c - 2 * b;
  const tt = den > 0 ? tau + (a - c) / (2 * den) : tau;
  const f = SR / tt;
  return f >= FMIN && f <= FMAX ? 69 + 12 * Math.log2(f / 440) : 0;
}

/** Courbe de hauteur d'un signal mono à 8 kHz : Float32Array (midi, 0 = pas de voix). */
export async function pitchCurve(x, onProgress = () => {}) {
  const hop = Math.round(HOP * SR);
  const n = Math.max(0, Math.floor((x.length - WIN) / hop));
  const tauMin = Math.floor(SR / FMAX), tauMax = Math.ceil(SR / FMIN), W = WIN - tauMax - 1;
  const cm = new Float32Array(tauMax + 2);
  const rms = new Float32Array(n), out = new Float32Array(n);
  for (let f = 0; f < n; f++) { let s = 0; const o = f * hop; for (let i = 0; i < WIN; i += 2) s += x[o + i] * x[o + i]; rms[f] = Math.sqrt(s / (WIN / 2)); }
  // seuil de présence : relatif au niveau de la piste (la voix séparée garde un peu de fond)
  const sorted = Array.from(rms).filter((v) => v > 1e-5).sort((a, b) => a - b);
  const p90 = sorted[Math.floor(sorted.length * 0.9)] || 0;
  const gate = Math.max(0.004, p90 * 0.12);
  for (let f = 0; f < n; f++) {
    if (rms[f] >= gate) out[f] = yinFrame(x, f * hop, cm, tauMin, tauMax, W);
    if (f % 1500 === 1499) { onProgress(f / n); await tick(); }
  }
  return clean(out);
}

/** Lissage : médiane, sauts d'octave repliés, points isolés retirés. */
function clean(c) {
  const n = c.length, o = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    if (!c[i]) continue;
    const win = [];
    for (let k = i - 3; k <= i + 3; k++) if (k >= 0 && k < n && c[k]) win.push(c[k]);
    win.sort((a, b) => a - b);
    const med = win[win.length >> 1];
    let v = c[i];
    while (v - med > 8) v -= 12;
    while (med - v > 8) v += 12;
    o[i] = win.length >= 3 ? v : 0;
  }
  // morceaux de voix trop courts (< 60 ms) : bruit
  for (let i = 0; i < n;) {
    if (!o[i]) { i++; continue; }
    let j = i; while (j < n && o[j]) j++;
    if (j - i < 3) o.fill(0, i, j);
    i = j;
  }
  return o;
}

/** Notes tenues dans la courbe : [{ t, d, p }]. */
export function curveNotes(c, t0 = 0) {
  const notes = [];
  let i = 0;
  const n = c.length;
  while (i < n) {
    if (!c[i]) { i++; continue; }
    let j = i, sum = 0, k = 0;
    const vals = [];
    while (j < n && c[j]) {
      const v = c[j];
      const mean = k ? sum / k : v;
      if (k >= 3 && Math.abs(v - mean) > 0.7 && c[j + 1] && Math.abs(c[j + 1] - mean) > 0.7) break;
      vals.push(v); sum += v; k++; j++;
    }
    if (k >= 5) {
      vals.sort((a, b) => a - b);
      const p = Math.round(vals[vals.length >> 1]);
      const prev = notes[notes.length - 1];
      const t = t0 + i * HOP, d = k * HOP;
      if (prev && prev.p === p && t - (prev.t + prev.d) < 0.07) prev.d = t + d - prev.t;
      else notes.push({ t, d, p });
    }
    i = Math.max(j, i + 1);
  }
  return notes.map((x) => ({ t: +x.t.toFixed(2), d: +x.d.toFixed(2), p: x.p }));
}

export function encodeCurve(c) {
  const b = new Uint8Array(c.length);
  for (let i = 0; i < c.length; i++) b[i] = c[i] ? Math.max(1, Math.min(255, Math.round((c[i] - LO) * 4) + 1)) : 0;
  let s = '';
  for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
  return btoa(s);
}

export function decodeCurve(str) {
  if (!str) return new Float32Array(0);
  const raw = atob(str), c = new Float32Array(raw.length);
  for (let i = 0; i < raw.length; i++) { const v = raw.charCodeAt(i); c[i] = v ? LO + (v - 1) / 4 : 0; }
  return c;
}

/** Mélodie d'un morceau, calculée depuis sa piste voix. Renvoie l'objet à ranger dans song.melody. */
export async function extractMelody(blob, { onProgress } = {}) {
  const buf = await decodeAt(blob, SR);
  const x = new Float32Array(buf.length);
  for (let ch = 0; ch < buf.numberOfChannels; ch++) { const d = buf.getChannelData(ch); for (let i = 0; i < x.length; i++) x[i] += d[i] / buf.numberOfChannels; }
  const c = await pitchCurve(x, onProgress);
  const notes = curveNotes(c);
  return { v: 1, hop: HOP, curve: encodeCurve(c), notes: notes.map((n) => [n.t, n.d, n.p]), at: Date.now() };
}

/** Piste voix d'un morceau (voix séparée de préférence). */
export function vocalStem(song) {
  const st = song.stems || [];
  return st.find((s) => s.kind === 'vocals' && s.sep) || st.find((s) => s.kind === 'vocals') || null;
}

export function melodyNotes(song) { return (song.melody?.notes || []).map(([t, d, p]) => ({ t, d, p })); }

/** Étendue chantée du morceau (10 % et 90 % du temps chanté). */
export function songRange(notes) {
  if (!notes.length) return null;
  const tot = notes.reduce((a, n) => a + n.d, 0);
  const s = [...notes].sort((a, b) => a.p - b.p);
  const at = (q) => { let acc = 0; for (const n of s) { acc += n.d; if (acc >= q * tot) return n.p; } return s[s.length - 1].p; };
  return { lo: at(0.08), hi: at(0.92), min: s[0].p, max: s[s.length - 1].p };
}

/**
 * Transposition conseillée pour la tessiture { lo, hi } : { semis, octave, fit } —
 * semis = demi-tons à appliquer au morceau (−6…+6), octave = −1/0/+1 si tu chantes à l'octave.
 */
export function suggestTranspose(notes, voice) {
  if (!notes.length || !voice) return null;
  const tot = notes.reduce((a, n) => a + n.d, 0);
  const vc = (voice.lo + voice.hi) / 2;
  const r = songRange(notes);
  let best = null;
  for (let semis = -6; semis <= 6; semis++) for (const octave of [-1, 0, 1]) {
    const s = semis + 12 * octave;
    let out = 0;
    for (const n of notes) { const p = n.p + s; out += n.d * (Math.max(0, voice.lo - p) + Math.max(0, p - voice.hi)); }
    const center = Math.abs((r.lo + r.hi) / 2 + s - vc);
    const cost = out / tot + Math.abs(semis) * 0.04 + center * 0.02 + Math.abs(octave) * 0.01;
    if (!best || cost < best.cost) best = { semis, octave, cost, out: out / tot };
  }
  // part du temps chanté dans ta tessiture
  const s = best.semis + 12 * best.octave;
  let inside = 0;
  for (const n of notes) { const p = n.p + s; if (p >= voice.lo && p <= voice.hi) inside += n.d; }
  return { semis: best.semis, octave: best.octave, fit: inside / tot, range: r };
}

/** Hauteur au micro, en direct (pour chanter avec la mélodie et mesurer sa tessiture). */
export class MicPitch {
  async start(deviceId) {
    this.stop();
    const c = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
    if (deviceId) c.deviceId = { ideal: deviceId };
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: c });
    this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    const src = this.ctx.createMediaStreamSource(this.stream);
    this.an = this.ctx.createAnalyser();
    this.an.fftSize = 2048;
    src.connect(this.an);
    this.buf = new Float32Array(2048);
    this.on = true;
    this.midi = 0; this.level = 0;
    const loop = () => { if (!this.on) return; this.frame(); this.timer = setTimeout(loop, 40); };
    loop();
  }
  frame() {
    this.an.getFloatTimeDomainData(this.buf);
    const sr = this.ctx.sampleRate, k = Math.max(1, Math.round(sr / SR));
    const n = Math.floor(this.buf.length / k), x = new Float32Array(n);
    let e = 0;
    for (let i = 0; i < n; i++) { let s = 0; for (let j = 0; j < k; j++) s += this.buf[i * k + j]; x[i] = s / k; e += x[i] * x[i]; }
    this.level = Math.sqrt(e / n);
    const tauMax = Math.min(Math.ceil((sr / k) / FMIN), (n >> 1) - 1), tauMin = Math.floor((sr / k) / FMAX);
    const cm = new Float32Array(tauMax + 2);
    let m = 0;
    if (this.level > 0.01) {
      // même calcul que la piste, à la fréquence décimée
      let run = 0; cm[0] = 1;
      const W = n - tauMax - 1;
      for (let tau = 1; tau <= tauMax + 1; tau++) { let s = 0; for (let i = 0; i < W; i++) { const d = x[i] - x[i + tau]; s += d * d; } run += s; cm[tau] = run ? (s * tau) / run : 1; }
      for (let t = tauMin; t <= tauMax; t++) if (cm[t] < 0.15) { while (t + 1 <= tauMax && cm[t + 1] < cm[t]) t++; const a = cm[t - 1], b = cm[t], c = cm[t + 1], den = a + c - 2 * b; const tt = den > 0 ? t + (a - c) / (2 * den) : t; m = 69 + 12 * Math.log2((sr / k / tt) / 440); break; }
    }
    this.midi = m;
    this.onFrame?.(m, this.level);
  }
  stop() {
    this.on = false; clearTimeout(this.timer);
    this.stream?.getTracks().forEach((t) => t.stop());
    this.ctx?.close?.();
    this.stream = null; this.ctx = null;
  }
}
