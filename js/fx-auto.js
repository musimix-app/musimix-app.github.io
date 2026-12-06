// MusiMix — réglage automatique des effets d'une piste : on écoute la piste (bruit de fond,
// équilibre grave / médium / aigu, sifflantes, écart entre passages doux et forts) puis on règle
// porte de bruit, dé-esseur, égaliseur, compresseur et réverbe pour un son propre et agréable.
// Une prise (micro) reçoit une vraie chaîne de studio ; une piste issue d'un morceau déjà mixé
// reçoit seulement de légères retouches (elle est déjà travaillée).

import { DEFAULT_FX } from './fx.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const r1 = (v) => Math.round(v * 10) / 10;

function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const a = (-2 * Math.PI) / len, wr = Math.cos(a), wi = Math.sin(a);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const ur = re[i + k], ui = im[i + k];
        const vr = re[i + k + len / 2] * cr - im[i + k + len / 2] * ci;
        const vi = re[i + k + len / 2] * ci + im[i + k + len / 2] * cr;
        re[i + k] = ur + vr; im[i + k] = ui + vi;
        re[i + k + len / 2] = ur - vr; im[i + k + len / 2] = ui - vi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
}

const pct = (arr, p) => { if (!arr.length) return -90; const a = [...arr].sort((x, y) => x - y); return a[Math.min(a.length - 1, Math.floor(p * a.length))]; };

/** Mesures sur le son (AudioBuffer). */
export function analyseTrack(buf) {
  const sr = buf.sampleRate, n = buf.length;
  const chs = Array.from({ length: buf.numberOfChannels }, (_, i) => buf.getChannelData(i));
  const mono = (i) => { let v = 0; for (const c of chs) v += c[i]; return v / chs.length; };
  // niveaux par tranches de 50 ms
  const F = Math.round(sr * 0.05);
  const lv = [];
  let peak = 0;
  for (let s = 0; s + F <= n; s += F) {
    let e = 0;
    for (let i = s; i < s + F; i += 2) { const v = mono(i); e += v * v; const a = Math.abs(v); if (a > peak) peak = a; }
    lv.push(10 * Math.log10(e / (F / 2) + 1e-12));
  }
  const loud = pct(lv, 0.9), floor = pct(lv, 0.1), body = pct(lv, 0.5);
  // spectre moyen sur les passages joués (FFT 4096, fenêtre de Hann)
  const N = 4096;
  const bands = [[20, 80], [80, 160], [160, 320], [320, 640], [640, 1250], [1250, 2500], [2500, 5000], [5000, 9000], [9000, Math.min(16000, sr / 2 - 1)]];
  const acc = new Float64Array(bands.length);
  let frames = 0;
  const step = Math.max(N, Math.floor(n / 220));
  const re = new Float32Array(N), im = new Float32Array(N);
  const thr = loud - 15;
  let sib = 0, sibN = 0;
  for (let s = 0; s + N <= n; s += step) {
    let e = 0;
    for (let i = 0; i < N; i++) { const v = mono(s + i); re[i] = v * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N)); im[i] = 0; e += v * v; }
    if (10 * Math.log10(e / N + 1e-12) < thr) continue;
    fft(re, im);
    const be = new Float64Array(bands.length);
    for (let k = 1; k < N / 2; k++) {
      const f = (k * sr) / N, p = re[k] * re[k] + im[k] * im[k];
      for (let b = 0; b < bands.length; b++) if (f >= bands[b][0] && f < bands[b][1]) { be[b] += p; break; }
    }
    let tot = 0;
    for (let b = 0; b < bands.length; b++) { acc[b] += be[b]; tot += be[b]; }
    // sifflantes : trames où 5–9 kHz domine
    const r = be[7] / (tot + 1e-12);
    sib += r > 0.25 ? 1 : 0; sibN++;
    frames++;
  }
  const db = Array.from(acc, (v) => 10 * Math.log10(v / Math.max(1, frames) + 1e-12));
  return { loud, floor, body, peakDb: 20 * Math.log10(peak + 1e-9), db, sibRate: sibN ? sib / sibN : 0, frames };
}

const VOICE = new Set(['vocals', 'backing']);

/** Devine l'instrument d'une prise d'après son nom et son spectre. */
function takeKind(st, a) {
  const l = (st.label || '').toLowerCase();
  if (/guit|gtr/.test(l)) return 'guitar';
  if (/piano|clavier|p-?95/.test(l)) return 'piano';
  if (/basse|bass/.test(l)) return 'bass';
  if (/voix|micro|chant|vocal|mic/.test(l)) return 'vocals';
  // voix : beaucoup d'énergie 160–2500 Hz, peu sous 80 Hz, des sifflantes
  const d = a.db;
  const voiceLike = d[0] < d[3] - 18 && a.sibRate > 0.03;
  return voiceLike ? 'vocals' : 'other';
}

/**
 * Propose des réglages. st : la piste ({kind, label}), a : analyseTrack(), info : { key, bpm }.
 * Rend un objet fx complet.
 */
export function autoFx(st, a) {
  const fx = JSON.parse(JSON.stringify(DEFAULT_FX));
  fx.preset = 'auto';
  const isTake = st.kind === 'take';
  const kind = isTake ? takeKind(st, a) : st.kind;
  const voice = VOICE.has(kind) || kind === 'vocals';
  const light = !isTake; // piste d'un morceau déjà mixé : retouches légères
  const k = light ? 0.45 : 0.75;     // force des corrections
  const d = a.db;
  // équilibre tonal : énergie par octave comparée au médium (un mix agréable est à peu près « rose »)
  const ref = (d[3] + d[4] + d[5]) / 3;
  const rel = d.map((v) => v - ref);
  const target = {
    vocals: [-24, -10, -3, 0, 0, 0, -2, -5, -10],
    guitar: [-22, -8, -2, 0, 0, -1, -3, -6, -11],
    piano: [-14, -4, -1, 0, 0, -1, -4, -8, -13],
    bass: [-2, 4, 3, 0, -4, -9, -15, -22, -30],
    drums: [-4, 2, 0, 0, -1, -2, -3, -4, -7],
  }[voice ? 'vocals' : kind] || [-14, -5, -1, 0, 0, -1, -3, -6, -11];
  const err = rel.map((v, i) => target[i] - v);
  fx.eq.on = true;
  // coupe-bas : supprime grondements et « pop » du micro sous la zone utile
  fx.eq.lowcut = voice ? (rel[0] > -16 ? 100 : 80) : kind === 'guitar' ? 80 : kind === 'piano' ? 35 : kind === 'bass' ? 30 : kind === 'drums' ? 0 : 40;
  fx.eq.low = r1(clamp(((err[1] + err[2]) / 2) * k, -5, 4));
  // médium : creuse la zone « carton » (250–500 Hz) si elle déborde, sinon la présence (2–3 kHz)
  const boxy = err[2] + err[3];
  if (boxy < -2) { fx.eq.midF = 380; fx.eq.mid = r1(clamp((boxy / 2) * k, light ? -3 : -4, 0)); }
  else { fx.eq.midF = voice ? 2500 : 1800; fx.eq.mid = r1(clamp(err[5] * k, -3, 3.5)); }
  fx.eq.high = r1(clamp(((err[6] + err[7]) / 2) * k, -4, 4));
  fx.eq.air = r1(clamp(err[8] * k * 0.8, -3, light ? 2 : 4));
  // dynamique : écart entre passages forts et ordinaires
  const range = a.loud - a.body;
  if (!light || range > 14) {
    fx.comp.on = true;
    fx.comp.ratio = r1(clamp(1.8 + range / 8, 2, voice ? 4.5 : 3.5) * (light ? 0.75 : 1));
    fx.comp.ratio = Math.max(1.5, fx.comp.ratio);
    fx.comp.thr = Math.round(clamp(a.loud - (light ? 4 : 9), -40, -6));
    fx.comp.attack = kind === 'drums' ? 15 : kind === 'bass' ? 12 : voice ? 6 : 10;
    fx.comp.release = kind === 'drums' ? 100 : 140;
  }
  if (!light) {
    // porte de bruit si on entend du souffle entre les phrases
    if (a.loud - a.floor > 20 && a.floor > -75) { fx.gate.on = true; fx.gate.thr = Math.round(clamp(a.floor + 8, -70, a.loud - 14)); }
    if (voice) {
      fx.deess.on = a.sibRate > 0.02 || fx.eq.high + fx.eq.air > 3;
      fx.deess.amount = r1(clamp(0.3 + a.sibRate * 3, 0.3, 0.75));
      fx.sat = { ...fx.sat, on: true, type: 'tape', drive: 3, mix: 0.4 };
      fx.reverb = { ...fx.reverb, on: true, type: 'plate', mix: 0.17, size: 1 };
      fx.delay = { ...fx.delay, on: true, type: 'pingpong', sync: '1/8.', fb: 0.22, mix: 0.08 };
    } else if (kind === 'guitar') {
      fx.reverb = { ...fx.reverb, on: true, type: 'studio', mix: 0.18 };
      fx.width = { on: true, amount: 1.25 };
    } else if (kind === 'piano') {
      fx.reverb = { ...fx.reverb, on: true, type: 'hall', mix: 0.2 };
      fx.width = { on: true, amount: 1.15 };
    } else if (kind !== 'bass') {
      fx.reverb = { ...fx.reverb, on: true, type: 'room', mix: 0.14 };
    }
  } else if (voice) {
    fx.reverb = { ...fx.reverb, on: true, type: 'plate', mix: 0.08 };
  }
  return { fx, kind, light };
}
