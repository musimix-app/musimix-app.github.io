// MusiMix — analyse de l'audio dans le navigateur : tempo, temps, mesures, tonalité et accords.
// Méthode classique (sans réseau de neurones) : enveloppe d'attaques → tempo par autocorrélation →
// temps par programmation dynamique (Ellis) ; chroma synchronisé sur les temps → gabarits d'accords
// (majeur, mineur, 7, m7) + note de basse → lissage de Viterbi → tonalité d'après les accords. Une bonne base, à vérifier.

import FFT from './vendor/unblend/vendor/fft.js';
import { decodeAt } from './wav.js';
import { parseChord as pChord, chordPcs as pPcs } from './theory.js';

const SR = 22050;
const SHARP = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLAT = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
const QUAL = [
  { suf: '', iv: [0, 4, 7], w: [1, 0.8, 0.9], bonus: 0 },
  { suf: 'm', iv: [0, 3, 7], w: [1, 0.8, 0.9], bonus: 0 },
  { suf: '7', iv: [0, 4, 7, 10], w: [1, 0.7, 0.8, 0.6], bonus: -0.06 },
  { suf: 'm7', iv: [0, 3, 7, 10], w: [1, 0.7, 0.8, 0.6], bonus: -0.06 },
];

const tick = () => new Promise((r) => setTimeout(r, 0));

async function mono(blobs) {
  let out = null;
  for (const b of blobs) {
    if (!b) continue;
    const buf = await decodeAt(b, SR);
    const n = buf.length;
    if (!out) out = new Float32Array(n);
    for (let c = 0; c < buf.numberOfChannels; c++) {
      const d = buf.getChannelData(c);
      const k = Math.min(n, out.length);
      for (let i = 0; i < k; i++) out[i] += d[i] / buf.numberOfChannels;
    }
  }
  return out;
}

/** Spectres de magnitude, trame par trame. cb(frameIndex, mag) */
async function stft(x, N, hop, cb) {
  const fft = new FFT(N);
  const win = new Float32Array(N).map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
  const inp = new Float64Array(N), out = fft.createComplexArray(), mag = new Float32Array(N / 2);
  const frames = Math.max(1, Math.floor((x.length - N) / hop) + 1);
  for (let f = 0; f < frames; f++) {
    const o = f * hop;
    for (let i = 0; i < N; i++) inp[i] = (x[o + i] || 0) * win[i];
    fft.realTransform(out, inp);
    for (let k = 0; k < N / 2; k++) mag[k] = Math.hypot(out[2 * k], out[2 * k + 1]);
    cb(f, mag);
    if (f % 200 === 199) await tick();
  }
  return frames;
}

// ── temps
async function onsetEnvelope(x) {
  const N = 1024, hop = 512;
  let prev = null;
  const env = [];
  await stft(x, N, hop, (f, mag) => {
    const lg = mag.map((m) => Math.log1p(100 * m));
    let s = 0;
    if (prev) for (let k = 1; k < N / 2; k++) { const d = lg[k] - prev[k]; if (d > 0) s += d; }
    env.push(s);
    prev = lg;
  });
  const e = Float32Array.from(env);
  // retire la tendance lente, normalise
  const w = 16, out = new Float32Array(e.length);
  for (let i = 0; i < e.length; i++) {
    let m = 0, c = 0;
    for (let j = Math.max(0, i - w); j <= Math.min(e.length - 1, i + w); j++) { m += e[j]; c++; }
    out[i] = Math.max(0, e[i] - m / c);
  }
  let sd = 0; for (const v of out) sd += v * v; sd = Math.sqrt(sd / out.length) || 1;
  for (let i = 0; i < out.length; i++) out[i] /= sd;
  return { env: out, fps: SR / hop };
}

function tempo(env, fps) {
  const acf = (L) => { let s = 0; for (let i = L; i < env.length; i++) s += env[i] * env[i - L]; return s / (env.length - L); };
  const minL = Math.round((60 / 200) * fps), maxL = Math.round((60 / 55) * fps);
  let best = 0, bestL = Math.round((60 / 100) * fps);
  for (let L = minL; L <= maxL; L++) {
    const bpm = (60 * fps) / L;
    const wgt = Math.exp(-0.5 * (Math.log2(bpm / 110) / 0.9) ** 2);
    const v = acf(L) * wgt;
    if (v > best) { best = v; bestL = L; }
  }
  // erreurs d'octave : un tempo lent dont le double est presque aussi marqué est en général le double
  let bpm = (60 * fps) / bestL;
  if (bpm < 85) {
    const half = bestL / 2, a = Math.max(acf(Math.floor(half)), acf(Math.ceil(half)));
    if (a > 0.35 * acf(bestL)) bpm *= 2;
  } else if (bpm > 165) {
    const a = acf(bestL * 2);
    if (a > 0.8 * acf(bestL)) bpm /= 2;
  }
  return bpm;
}

function trackBeats(env, fps, bpm) {
  const p = (60 / bpm) * fps;
  const n = env.length, score = new Float32Array(n), back = new Int32Array(n).fill(-1);
  const alpha = 100;
  for (let t = 0; t < n; t++) {
    let best = 0, bi = -1;
    for (let q = Math.max(0, Math.round(t - 2 * p)); q <= t - Math.round(p / 2); q++) {
      const v = score[q] - alpha * Math.log((t - q) / p) ** 2;
      if (bi < 0 || v > best) { best = v; bi = q; }
    }
    score[t] = env[t] + (bi >= 0 ? best : 0);
    back[t] = bi;
  }
  // part de la meilleure fin dans le dernier temps
  let t = n - 1, bs = -Infinity;
  for (let i = Math.max(0, Math.round(n - p)); i < n; i++) if (score[i] > bs) { bs = score[i]; t = i; }
  const beats = [];
  while (t >= 0) { beats.push(t / fps); t = back[t]; }
  return beats.reverse();
}

// ── chroma
async function chromaFrames(x, lo, hi) {
  const N = 8192, hop = 2048;
  const binPc = new Int8Array(N / 2).fill(-1), binW = new Float32Array(N / 2);
  for (let k = 1; k < N / 2; k++) {
    const f = (k * SR) / N;
    if (f < lo || f > hi) continue;
    const midi = 69 + 12 * Math.log2(f / 440);
    const near = Math.round(midi);
    const dev = Math.abs(midi - near);
    if (dev > 0.4) continue;
    binPc[k] = ((near % 12) + 12) % 12;
    binW[k] = 1 - dev * 1.5;
  }
  const frames = [];
  await stft(x, N, hop, (f, mag) => {
    const c = new Float32Array(12);
    for (let k = 1; k < N / 2; k++) if (binPc[k] >= 0) c[binPc[k]] += Math.sqrt(mag[k]) * binW[k];
    frames.push(c);
  });
  return { frames, fps: SR / hop, t0: N / 2 / SR };
}

function beatSync(ch, beats, dur) {
  const out = [];
  for (let b = 0; b < beats.length; b++) {
    const s = beats[b], e = beats[b + 1] ?? Math.min(dur, s + (beats[b] - (beats[b - 1] ?? s - 0.5)));
    const c = new Float32Array(12);
    let n = 0;
    for (let f = Math.max(0, Math.floor((s - ch.t0) * ch.fps)); f < ch.frames.length && f / ch.fps + ch.t0 < e; f++) {
      for (let k = 0; k < 12; k++) c[k] += ch.frames[f][k];
      n++;
    }
    out.push({ s, e, c, n });
  }
  return out;
}

const norm = (v) => { let s = 0; for (const x of v) s += x * x; s = Math.sqrt(s); return s ? v.map((x) => x / s) : v; };

/** Tonalité d'après la durée des accords : diatoniques, avec du poids pour la tonique et la dominante. */
function keyFromChords(path, states, bh) {
  const dur = new Map();
  path.forEach((s, t) => { if (s < states.length) dur.set(s, (dur.get(s) || 0) + (bh[t].e - bh[t].s)); });
  let best = { score: -Infinity, root: 0, mode: 'maj' };
  for (let r = 0; r < 12; r++) for (const mode of ['maj', 'min']) {
    const key = { root: r, mode };
    const dia = diatonic(key);
    let sc = 0;
    for (const [s, d] of dur) {
      const st = states[s];
      const triad = st.q.iv.slice(0, 3);
      if (dia(st.root, triad)) sc += d;
      const tonic = st.root === r && (mode === 'maj' ? st.q.suf === '' || st.q.suf === '7' : st.q.suf.startsWith('m'));
      if (tonic) sc += 0.6 * d;
      if (st.root === (r + 7) % 12) sc += 0.2 * d;
    }
    if (mode === 'min') sc -= 0.01; // à égalité, majeur
    if (sc > best.score) best = { score: sc, root: r, mode };
  }
  return best;
}

function useFlats(key) {
  const majRoot = key.mode === 'maj' ? key.root : (key.root + 3) % 12;
  return [5, 10, 3, 8, 1, 6].includes(majRoot); // F Bb Eb Ab Db Gb
}

function diatonic(key) {
  const majRoot = key.mode === 'maj' ? key.root : (key.root + 3) % 12;
  const scale = [0, 2, 4, 5, 7, 9, 11].map((x) => (x + majRoot) % 12);
  return (root, iv) => iv.every((i) => scale.includes((root + i) % 12));
}

/**
 * blobs : { harmony: [Blob…] (guitare, piano, autres, ou le morceau), bass: Blob|null, drums: Blob|null }
 * Retourne { bpm, beats, downbeats, key, chords: [{ s, e, name }] }.
 */
export async function analyzeAudio({ harmony, bass, drums }, { duration, onProgress = () => {} } = {}) {
  onProgress(0, 'Écoute du rythme…');
  const xr = await mono([drums || harmony[0]].concat(drums ? [] : harmony.slice(1)));
  const { env, fps } = await onsetEnvelope(xr);
  const bpm = tempo(env, fps);
  let beats = trackBeats(env, fps, bpm);
  const dur = duration || xr.length / SR;
  // prolonge la grille jusqu'au début / à la fin
  const per = 60 / bpm;
  while (beats.length && beats[0] - per > 0.05) beats.unshift(beats[0] - per);
  onProgress(0.35, 'Écoute des accords…');
  const xh = await mono(harmony.concat(bass ? [bass] : []));
  const ch = await chromaFrames(xh, 90, 2500);
  onProgress(0.7, 'Écoute de la basse…');
  const xb = bass ? await mono([bass]) : xh;
  const cb = await chromaFrames(xb, 35, 260);
  const bh = beatSync(ch, beats, dur), bb = beatSync(cb, beats, dur);

  // états : 12 fondamentales × qualités + « pas d'accord »
  const states = [];
  for (let r = 0; r < 12; r++) for (const q of QUAL) {
    const tpl = new Float32Array(12);
    q.iv.forEach((iv, k) => { tpl[(r + iv) % 12] = q.w[k]; });
    states.push({ root: r, q, tpl: norm(tpl) });
  }
  const energy = bh.map((b) => b.c.reduce((s, v) => s + v, 0) / Math.max(1, b.n));
  const eRef = [...energy].sort((a, b) => a - b)[Math.floor(energy.length * 0.6)] || 1;
  const base = bh.map((b, i) => {
    const c = norm(b.c), bc = norm(bb[i].c);
    const sc = states.map((st) => {
      let s = 0; for (let k = 0; k < 12; k++) s += c[k] * st.tpl[k];
      return s + 0.25 * bc[st.root] + st.q.bonus;
    });
    sc.push(energy[i] < eRef * 0.08 ? 1.2 : 0.2); // « N »
    return sc;
  });

  // Viterbi (pénalité de changement plus faible en début de mesure)
  const run = (emit, downPhase) => {
    const S = emit[0].length, T = emit.length;
    let prev = emit[0].slice();
    const bp = [];
    for (let t = 1; t < T; t++) {
      const pen = downPhase == null ? 0.22 : (t % 4 === downPhase ? 0.12 : t % 2 === downPhase % 2 ? 0.2 : 0.34);
      let bi = 0; for (let s = 1; s < S; s++) if (prev[s] > prev[bi]) bi = s;
      const cur = new Float32Array(S), arg = new Int16Array(S);
      for (let s = 0; s < S; s++) {
        const stay = prev[s], jump = prev[bi] - pen;
        if (stay >= jump) { cur[s] = stay + emit[t][s]; arg[s] = s; } else { cur[s] = jump + emit[t][s]; arg[s] = bi; }
      }
      bp.push(arg); prev = cur;
    }
    let s = 0; for (let k = 1; k < prev.length; k++) if (prev[k] > prev[s]) s = k;
    const path = [s];
    for (let t = bp.length - 1; t >= 0; t--) { s = bp[t][s]; path.push(s); }
    return path.reverse();
  };
  // 1er passage sans a priori → mesures et tonalité (d'après les accords trouvés)
  let path = run(base, null);
  const changes = [0, 0, 0, 0];
  for (let t = 1; t < path.length; t++) if (path[t] !== path[t - 1]) changes[t % 4]++;
  const down = changes.indexOf(Math.max(...changes));
  const key = keyFromChords(path, states, bh);
  const names = useFlats(key) ? FLAT : SHARP;
  const isDia = diatonic(key);
  // 2e passage : léger avantage aux accords de la tonalité, changements plutôt en début de mesure
  const emit = base.map((sc) => sc.map((v, k) => (k < states.length && isDia(states[k].root, states[k].q.iv) ? v + 0.05 : v)));
  path = run(emit, down);
  states.forEach((st) => { st.name = names[st.root] + st.q.suf; });

  const chords = [];
  path.forEach((s, t) => {
    const name = s === states.length ? null : states[s].name;
    const b = bh[t];
    const last = chords[chords.length - 1];
    if (last && last.name === name) last.e = b.e;
    else chords.push({ s: b.s, e: b.e, name });
  });
  const out = chords.filter((c) => c.name);
  onProgress(1, 'Analyse terminée');
  const downbeats = beats.filter((_, i) => i % 4 === down);
  return {
    bpm: Math.round(bpm),
    beats: beats.map((x) => +x.toFixed(3)),
    downbeats: downbeats.map((x) => +x.toFixed(3)),
    key: names[key.root] + (key.mode === 'min' ? 'm' : ''),
    chords: out.map((c) => ({ s: +c.s.toFixed(3), e: +c.e.toFixed(3), name: c.name })),
  };
}

// briques réutilisées par le calage des paroles et des accords (lyricsync.js)
export { onsetEnvelope, tempo, trackBeats, chromaFrames, beatSync, SR as ANALYSIS_SR };

// une trame d'attaque est datée par son début alors que l'attaque tombe vers son milieu
const LEAD = 512 / SR;

/**
 * Grille des temps qui suit le morceau de près (pour les accords joués) : suivi des temps au tempo donné,
 * puis chaque temps recalé sur l'attaque la plus proche (±45 ms), et le « swing » mesuré (croches égales
 * ou ternaires, comme dans un shuffle).
 * blobs : toutes les pistes instrumentales (batterie, basse, guitare…, ou le morceau), additionnées.
 * Retourne { beats: [s…], swing } — swing = place de la 2e croche dans le temps (0,5 = égales, ~0,67 = ternaire).
 */
export async function followBeats(blobs, { bpm, drums = null } = {}) {
  // la batterie (grosse caisse, caisse claire) donne les temps : elle compte double ; les autres
  // instruments prennent le relais là où elle se tait (intro, couplet calme…)
  const parts = [];
  if (drums) { const xd = await mono([drums]); if (xd) parts.push({ e: await onsetEnvelope(xd), w: 1 }); }
  const xo = blobs.length ? await mono(blobs) : null;
  if (xo) parts.push({ e: await onsetEnvelope(xo), w: drums ? 0.5 : 1 });
  if (!parts.length) return { beats: [], swing: 0.5 };
  const fps = parts[0].e.fps, len = Math.min(...parts.map((p) => p.e.env.length));
  const env = new Float32Array(len);
  for (const p of parts) for (let i = 0; i < len; i++) env[i] += p.w * p.e.env[i];
  let b = bpm && bpm > 40 && bpm < 240 ? bpm : tempo(env, fps);
  while (b < 70) b *= 2;
  while (b > 180) b /= 2;
  const raw = trackBeats(env, fps, b);
  const w = Math.round(0.045 * fps);
  const peak = (c, ww) => {
    let best = c, bv = -1;
    for (let i = Math.max(1, c - ww); i <= Math.min(env.length - 2, c + ww); i++) {
      if (env[i] >= env[i - 1] && env[i] >= env[i + 1]) { const v = env[i] * (1 - 0.5 * Math.abs(i - c) / ww); if (v > bv) { bv = v; best = i; } }
    }
    return { i: best, v: bv };
  };
  let beats = raw.map((t) => { const p = peak(Math.round(t * fps), w); return (p.v > 0.8 ? p.i / fps : t) + LEAD; });
  const per = 60 / b;
  beats = beats.filter((t, i) => i === 0 || t - beats[i - 1] > per * 0.4);
  // swing : où tombe l'énergie entre deux temps ?
  const at = (t) => { const f = Math.round((t - LEAD) * fps); let m = 0; for (let k = f - 1; k <= f + 1; k++) if (env[k] > m) m = env[k]; return m; };
  const score = (u) => { let s0 = 0; for (let i = 0; i + 1 < beats.length; i++) s0 += at(beats[i] + u * (beats[i + 1] - beats[i])); return s0; };
  let swing = 0.5, bestS = score(0.5);
  for (let u = 0.6; u <= 0.72; u += 0.01) { const v = score(u); if (v > bestS) { bestS = v; swing = u; } }
  if (bestS < 1.4 * score(0.5)) swing = 0.5; // pas franchement ternaire : croches égales
  // passages « libres » (intro jouée sans tempo, rubato…) : les attaques ne tombent pas plus sur les temps
  // qu'à côté. On compare, sur 8 temps glissants, l'énergie sur les temps et à 37 % entre deux temps.
  const sal = (t) => { const f = Math.round((t - LEAD) * fps); let m = 0; for (let k = f - 2; k <= f + 2; k++) if (env[k] > m) m = env[k]; return m; };
  const on = beats.map((t) => sal(t)), off = beats.map((t, i) => sal(t + 0.37 * ((beats[i + 1] ?? t + per) - t)));
  const freeB = beats.map((_, i) => {
    let a = 0, c = 0;
    for (let k = Math.max(0, i - 4); k < Math.min(beats.length, i + 4); k++) { a += on[k]; c += off[k]; }
    return a < 1.6 * c + 1e-6;
  });
  // trous de moins de 4 temps bouchés ; passages d'au moins 8 temps
  for (let i = 0; i < freeB.length; i++) if (!freeB[i]) { let j = i; while (j < freeB.length && !freeB[j]) j++; if (i > 0 && j < freeB.length && j - i < 4) for (let k = i; k < j; k++) freeB[k] = true; i = j - 1; }
  const free = [];
  for (let i = 0; i < beats.length;) {
    if (!freeB[i]) { i++; continue; }
    let j = i; while (j + 1 < beats.length && freeB[j + 1]) j++;
    if (j - i >= 7) free.push([Math.round(beats[i] * 1000) / 1000, Math.round((beats[j + 1] ?? beats[j] + per) * 1000) / 1000]);
    i = j + 1;
  }
  // un passage libre qui commence dans les premiers temps (ou finit dans les derniers) va jusqu'au bout
  if (free.length && free[0][0] < beats[0] + 3 * per) free[0][0] = 0;
  if (free.length && free[free.length - 1][1] > beats[beats.length - 1] - 3 * per) free[free.length - 1][1] = beats[beats.length - 1] + 30;
  return { beats, swing: Math.round(swing * 100) / 100, free };
}

/**
 * Enveloppe d'attaques de référence du morceau (toutes les pistes additionnées), fine (~5 ms) :
 * sert à mesurer, pendant la lecture, le retard entre l'horloge du lecteur et le son qui sort vraiment.
 * Retourne { env: Float32Array, dt } (env[i] = attaque à i·dt secondes du morceau).
 */
export async function refEnvelope(blobs) {
  const x = await mono(blobs);
  if (!x) return null;
  const hop = 110, win = 220, n = Math.floor((x.length - win) / hop);
  const env = new Float32Array(Math.max(0, n));
  let prev = 0, last = 0;
  for (let f = 0; f < n; f++) {
    let e = 0;
    for (let i = f * hop; i < f * hop + win; i++) { const d = x[i] - last; last = x[i]; e += d * d; }
    e = Math.sqrt(e / win);
    env[f] = Math.max(0, e - prev);
    prev = e;
    if (f % 20000 === 19999) await tick();
  }
  // daté au milieu de la fenêtre
  return { env, dt: hop / SR, t0: win / 2 / SR };
}


/**
 * Place chaque changement d'accord sur le temps où on l'entend vraiment changer dans l'audio.
 * Pour chaque changement : on essaie les temps voisins (±3) et on garde celui où les temps d'avant
 * ressemblent le plus à l'accord d'avant et ceux d'après à l'accord d'après (chroma de la guitare,
 * du piano, de la basse…). Les accords restent dans le même ordre ; un changement peu net ne bouge pas.
 * chords : [{ name, s }] ; beats : grille des temps. Retourne les nouveaux débuts (s), même longueur.
 */
export async function alignChords(blobs, beats, chords, { duration, free = [] } = {}) {
  const x = await mono(blobs);
  if (!x || beats.length < 8 || chords.length < 2) return chords.map((c) => c.s);
  const ch = await chromaFrames(x, 55, 2500);
  const dur = duration || x.length / SR;
  const bs = beatSync(ch, beats, dur).map((b) => norm(b.c));
  const tplCache = new Map();
  const tpl = (name) => {
    if (tplCache.has(name)) return tplCache.get(name);
    const c = pChord(name); let v = null;
    if (c) { v = new Float32Array(12); pPcs(c).forEach((pc, i) => { v[((pc % 12) + 12) % 12] += i === 0 ? 1.3 : 1; }); if (c.bass != null) v[c.bass % 12] += 0.6; v = norm(v); }
    tplCache.set(name, v); return v;
  };
  const sim = (k, name) => { const t = tpl(name), b = bs[k]; if (!t || !b) return 0; let s0 = 0; for (let i = 0; i < 12; i++) s0 += t[i] * b[i]; return s0; };
  const near = (t) => { let lo = 0, hi = beats.length - 1; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (beats[m] <= t) lo = m; else hi = m; } return Math.abs(beats[lo] - t) <= Math.abs(beats[hi] - t) ? lo : hi; };
  const j0 = chords.map((c) => near(c.s));
  const out = j0.slice();
  let prevJ = -1;
  for (let i = 0; i < chords.length; i++) {
    const a = i ? chords[i - 1].name : null, b = chords[i].name;
    if (!i || a === b || !tpl(a) || !tpl(b)) { out[i] = Math.max(j0[i], prevJ + 1); prevJ = out[i]; continue; }
    const gapL = j0[i] - (j0[i - 1] ?? j0[i] - 4), gapR = (j0[i + 1] ?? j0[i] + 4) - j0[i];
    const W = Math.max(1, Math.min(4, gapL, gapR));
    const score = (j) => { let s0 = 0; for (let k = j - W; k < j; k++) s0 += sim(k, a) - sim(k, b); for (let k = j; k < j + W; k++) s0 += sim(k, b) - sim(k, a); return s0 / W; };
    const base = score(j0[i]);
    let bj = j0[i], bv = base;
    for (let j = j0[i] - 3; j <= j0[i] + 3; j++) {
      if (j <= prevJ || j < W || j + W >= bs.length) continue;
      const v = score(j) - 0.008 * Math.abs(j - j0[i]);
      if (v > bv) { bv = v; bj = j; }
    }
    if (bj !== j0[i] && bv - base < 0.012) bj = j0[i]; // pas nettement mieux : on ne touche pas
    out[i] = Math.max(bj, prevJ + 1); prevJ = out[i];
  }
  const times = out.map((j) => beats[Math.min(beats.length - 1, j)]);
  // dans un passage libre (sans tempo), la grille ne veut rien dire : l'accord va sur l'attaque d'harmonie
  // la plus nette à ±0,5 s de l'endroit prévu
  if (free.length) {
    const { env, fps } = await onsetEnvelope(x);
    const isFree = (t) => free.some(([a, b]) => t >= a - 0.05 && t < b);
    chords.forEach((c, i) => {
      if (!isFree(c.s)) return;
      const f0 = Math.round(c.s * fps), w = Math.round(0.5 * fps);
      let best = -1, bv = 0;
      const loc = []; for (let k = Math.max(0, f0 - w * 3); k < Math.min(env.length, f0 + w * 3); k++) loc.push(env[k]);
      loc.sort((p, q) => p - q);
      const thr = loc[Math.floor(loc.length * 0.8)] || 0;
      for (let k = Math.max(1, f0 - w); k <= Math.min(env.length - 2, f0 + w); k++) {
        if (env[k] < thr || env[k] < env[k - 1] || env[k] < env[k + 1]) continue;
        const v = env[k] * (1 - 0.5 * Math.abs(k - f0) / w);
        if (v > bv) { bv = v; best = k; }
      }
      times[i] = best >= 0 ? best / fps + LEAD : c.s;
    });
    for (let i = 1; i < times.length; i++) if (times[i] <= times[i - 1]) times[i] = times[i - 1] + 0.05;
  }
  return times;
}
