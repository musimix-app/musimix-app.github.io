// MusiMix Looper — analyse de la première boucle : où tu commences, ton tempo, la longueur juste
// (en mesures entières), les accords de chaque mesure, la tonalité, et si tu as joué la suite deux fois.

import { onsetEnvelope, tempo as estimateTempo, chromaFrames, ANALYSIS_SR } from '../analyze.js';
import { guessKeyFromChords } from '../theory.js';

/** Rééchantillonne un signal mono (rapide, avec filtre anti-repliement de l'OfflineAudioContext). */
export async function resample(x, from, to) {
  if (from === to) return x;
  const n = Math.max(1, Math.round((x.length * to) / from));
  const oc = new OfflineAudioContext(1, n, to);
  const b = oc.createBuffer(1, x.length, from);
  b.copyToChannel(x, 0);
  const s = oc.createBufferSource();
  s.buffer = b; s.connect(oc.destination); s.start();
  return (await oc.startRendering()).getChannelData(0);
}

/** Tempo par « peigne » ancré sur la première attaque (le jeu commence sur un temps). */
function combTempo(env, fps) {
  const at = (x) => { const i = Math.floor(x), f = x - i; return i + 1 < env.length ? env[i] * (1 - f) + env[i + 1] * f : 0; };
  let mx = 0; for (const v of env) mx = Math.max(mx, v);
  let last = 0; for (let i = env.length - 1; i >= 0; i--) if (env[i] > mx * 0.3) { last = i; break; }
  if (last < fps * 1.2) return null;
  const raw = (bpm) => {
    const p = (60 / bpm) * fps;
    let bestPh = 0;
    for (let ph = -2; ph <= 2; ph += 0.5) {
      let s = 0, n = 0;
      for (let x = ph; x <= last + 1; x += p) { if (x >= 0) { s += Math.max(at(x - 0.5), at(x), at(x + 0.5)); n++; } }
      // demi-temps : un peu de crédit (croches), sans en faire des temps
      let h = 0; for (let x = ph + p / 2; x <= last; x += p) if (x >= 0) h += at(x);
      const v = n ? (s + 0.15 * h) / n : 0;
      if (v > bestPh) bestPh = v;
    }
    return bestPh;
  };
  let best = null;
  for (let bpm = 50; bpm <= 200; bpm += 0.1) {
    const prior = Math.exp(-0.5 * (Math.log2(bpm / 100) / 0.75) ** 2);
    const sc = raw(bpm) * (0.6 + 0.4 * prior);
    if (!best || sc > best.sc) best = { sc, bpm };
  }
  if (!best) return null;
  // erreur d'octave : un tempo lent dont le double colle presque aussi bien est en général le double
  if (best.bpm < 72 && raw(best.bpm * 2) > 0.8 * raw(best.bpm)) best.bpm *= 2;
  else if (best.bpm > 160 && raw(best.bpm / 2) > 0.9 * raw(best.bpm)) best.bpm /= 2;
  return best.bpm;
}

/** Note la plus grave nettement présente entre deux temps (Goertzel de Mi0 à Do4) → classe de hauteur. */
function lowestNote(x, a, b) {
  const sr = ANALYSIS_SR, i0 = Math.max(0, Math.floor(a * sr)), i1 = Math.min(x.length, Math.floor(b * sr));
  const blk = Math.round(0.4 * sr);
  if (i1 - i0 < blk / 2) return null;
  const E = new Float64Array(61);
  for (let m = 28; m <= 60; m++) {
    const f = 440 * 2 ** ((m - 69) / 12), w = (2 * Math.PI * f) / sr, cw = 2 * Math.cos(w);
    for (let o = i0; o + blk / 2 <= i1; o += blk) {
      let s1 = 0, s2 = 0; const end = Math.min(i1, o + blk), n = end - o;
      for (let i = o; i < end; i++) { const h = 0.5 - 0.5 * Math.cos((2 * Math.PI * (i - o)) / n); const s0 = x[i] * h + cw * s1 - s2; s2 = s1; s1 = s0; }
      E[m] += s1 * s1 + s2 * s2 - cw * s1 * s2;
    }
  }
  let mx = 0; for (let m = 28; m <= 60; m++) mx = Math.max(mx, E[m]);
  if (!mx) return null;
  for (let m = 28; m <= 60; m++) if (E[m] > mx * 0.3 && E[m] >= (E[m - 1] || 0) && E[m] >= (E[m + 1] || 0)) return m % 12;
  return null;
}

/** Énergie par trames de 10 ms. */
function rmsFrames(x, sr, hopS = 0.01) {
  const hop = Math.max(1, Math.round(sr * hopS));
  const out = new Float32Array(Math.ceil(x.length / hop));
  for (let f = 0; f < out.length; f++) {
    let s = 0; const a = f * hop, b = Math.min(x.length, a + hop);
    for (let i = a; i < b; i++) s += x[i] * x[i];
    out[f] = Math.sqrt(s / Math.max(1, b - a));
  }
  return { rms: out, hop: hopS };
}

const pct = (arr, p) => { const a = Float32Array.from(arr).sort(); return a[Math.min(a.length - 1, Math.floor(p * a.length))] || 0; };

/**
 * Bruit bref (doigt qui tape l'écran, déclic) dont l'attaque est à la trame i ?
 * Une note ou un accord sonne encore 80 à 200 ms après l'attaque ; un tapotement est déjà retombé.
 */
function isTap(rms, i) {
  let p = i; for (let k = i; k < Math.min(rms.length, i + 4); k++) if (rms[k] > rms[p]) p = k;
  let before = 0, nb = 0; for (let k = Math.max(0, i - 10); k < i; k++) { before += rms[k]; nb++; }
  before = nb ? before / nb : 0;
  let after = 0, na = 0; for (let k = p + 8; k <= Math.min(rms.length - 1, p + 20); k++) { after += rms[k]; na++; }
  if (!na) return true; // tout au bout de l'enregistrement : rien ne sonne après
  after /= na;
  // et il est très court : moins de 40 ms au-dessus du tiers de son pic
  let k = p; const lim = before + 0.33 * (rms[p] - before);
  while (k < rms.length && rms[k] > lim) k++;
  return k - p <= 4 && after - before < 0.2 * (rms[p] - before);
}

/** Début et fin du jeu dans l'enregistrement (secondes), sans les tapotements sur l'écran. */
export function activity(x, sr, { startTaps = true } = {}) {
  const { rms, hop } = rmsFrames(x, sr);
  const noise = Math.max(1e-5, pct(rms, 0.1));
  const loud = pct(rms, 0.95);
  const thr = Math.max(noise * 4, loud * 0.08, 0.0025);
  const taps = [];
  // au début : le doigt qui appuie sur « Enregistrer » (le micro du téléphone l'entend fort)
  // début : une vraie attaque qui tient (pas un petit bruit de fond qui dépasse un instant)
  const sustained = (i) => { let m = 0, n = 0; for (let k = i; k < Math.min(rms.length, i + Math.round(0.2 / hop)); k++) { m += rms[k]; n++; } return n && m / n > thr; };
  const firstFrom = (i0) => { for (let i = i0; i < rms.length; i++) if (rms[i] > thr && (rms[i] > loud * 0.12 || sustained(i))) return i; return -1; };
  let a = firstFrom(0);
  if (a < 0) return null;
  for (let tries = 0; startTaps && tries < 3 && a >= 0 && a * hop < 0.8 && isTap(rms, a); tries++) {
    taps.push([Math.max(0, a - 2) * hop, (a + 12) * hop]);
    let j = a + 12;
    while (j < rms.length && rms[j] > thr) j++;
    while (j < rms.length && rms[j] <= thr) j++;
    a = j < rms.length ? j : -1;
  }
  if (a < 0) return null;
  // bruit isolé avant le jeu (doigt sur la tablette, choc sur le pied de micro…) : moins d'1 s de son
  // puis plus d'1,2 s de silence avant de vraiment jouer → ce n'est pas la première note
  if (startTaps) {
    const gapN = Math.round(1.2 / hop), shortN = Math.round(1.0 / hop);
    for (let tries = 0; tries < 4; tries++) {
      let j = a, last = a;
      while (j < rms.length && j - last < gapN) { if (rms[j] > thr) last = j; j++; }
      if (j >= rms.length) break; // pas de long silence après
      if (last - a >= shortN) {
        // passage plus long (une phrase dite, un essai…) suivi d'un très long silence (≥ 2,5 s) avant de vraiment jouer :
        // ce n'est pas le début de la boucle non plus
        const longGap = Math.round(2.5 / hop);
        let q = j; while (q < rms.length && rms[q] <= thr) q++;
        if (q - (last + 1) < longGap || (last - a) * hop > 6) break;
      }
      let k = j; while (k < rms.length && rms[k] <= thr) k++;
      if (k >= rms.length) break; // rien après : c'était bien le jeu
      taps.push([Math.max(0, a - 2) * hop, (last + 5) * hop]);
      a = k;
    }
  }
  // remonte jusqu'au tout début de l'attaque (au plus 40 ms)
  let s = a;
  while (s > 0 && a - s < 4 && rms[s - 1] > noise * 1.6) s--;
  // à la fin : l'appui sur « Terminer » (sinon il compte comme une note et ajoute une mesure)
  let cut = rms.length;
  const from = Math.max(a + 20, rms.length - Math.round(0.8 / hop));
  for (let i = from; i < rms.length; i++) {
    let b = 0; for (let k = i - 6; k < i; k++) b += rms[k]; b /= 6;
    if (rms[i] > thr && rms[i] > 2.2 * b && rms[i - 1] <= 2.2 * b && isTap(rms, i)) { cut = Math.max(a + 1, i - 2); taps.push([cut * hop, Math.min(rms.length, i + 12) * hop]); break; }
  }
  let e = cut - 1;
  while (e > a && rms[e] < thr) e--;
  return { start: s * hop, end: (e + 1) * hop, noise, thr, rms, hop, taps };
}

/** Efface les tapotements repérés (fondu de 5 ms) pour qu'on ne les entende pas dans la boucle. */
export function muteTaps(x, sr, taps = []) {
  const f = Math.round(0.005 * sr);
  for (const [t0, t1] of taps) {
    const a = Math.max(0, Math.round(t0 * sr)), b = Math.min(x.length, Math.round(t1 * sr));
    for (let i = a; i < b; i++) {
      const g = Math.max(0, Math.min(1, Math.min(i - a, b - 1 - i) / f));
      x[i] *= 1 - g;
    }
  }
  return x;
}

/** Accords par mesure à partir du chroma. */
async function barChords(x22, beats, beatsPerBar, nBars) {
  const { frames, fps, t0 } = await chromaFrames(x22, 55, 1800);
  const at = (t) => Math.max(0, Math.min(frames.length - 1, Math.round((t - t0) * fps)));
  const sum = (a, b) => {
    const c = new Float32Array(12);
    for (let f = at(a); f <= Math.max(at(a), at(b) - 1); f++) for (let k = 0; k < 12; k++) c[k] += frames[f][k];
    c.bass = lowestNote(x22, a, b);
    return c;
  };
  const rec = (c) => recognize(c, c.bass);
  const bars = [];
  for (let b = 0; b < nBars; b++) {
    const s = beats[b * beatsPerBar], e = beats[(b + 1) * beatsPerBar];
    const whole = sum(s, e);
    const best = rec(whole);
    // deux accords dans la mesure ? (moitiés nettement différentes)
    const mid = beats[b * beatsPerBar + Math.floor(beatsPerBar / 2)];
    const h1 = rec(sum(s, mid)), h2 = rec(sum(mid, e));
    if (beatsPerBar >= 4 && h1 && h2 && h1.name !== h2.name && h1.score > 0.78 && h2.score > 0.78 && Math.min(h1.score, h2.score) > (best?.score || 0) + 0.04) {
      bars.push({ chords: [h1.name, h2.name], chroma: whole });
    } else bars.push({ chords: [best && best.score > 0.55 ? best.name : null], chroma: whole });
  }
  return bars;
}

const KEYN = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
function keyOf(names) {
  const k = names.length ? guessKeyFromChords(names.map((name) => ({ name }))) : null;
  return k ? KEYN[k.pc] + (k.minor ? 'm' : '') : null;
}

// accords : on préfère l'accord parfait, une 7e n'est retenue que si elle s'entend nettement
// (les harmoniques d'un accord parfait ressemblent souvent à une 7e majeure)
const NAMES = ['C', 'C#', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const QUAL = [['', [0, 4, 7], 0], ['m', [0, 3, 7], 0], ['7', [0, 4, 7, 10], 0.08], ['m7', [0, 3, 7, 10], 0.08], ['maj7', [0, 4, 7, 11], 0.1], ['sus4', [0, 5, 7], 0.04], ['sus2', [0, 2, 7], 0.05], ['dim', [0, 3, 6], 0.06]];
function recognize(c, bass = null) {
  let best = null;
  for (let r = 0; r < 12; r++) for (const [suf, iv, pen] of QUAL) {
    const t = new Array(12).fill(0);
    iv.forEach((i, k) => { t[(r + i) % 12] = k === 0 ? 1.15 : i === 7 ? 0.8 : 1; });
    // la note la plus grave départage (Fa contre La mineur…)
    const sc = cos(c, t) - pen + (bass == null ? 0 : bass === r ? 0.07 : iv.some((i) => (r + i) % 12 === bass) ? 0 : -0.05);
    if (!best || sc > best.score) best = { name: NAMES[r] + suf, score: sc };
  }
  return best;
}

const cos = (a, b) => { let d = 0, n1 = 0, n2 = 0; for (let i = 0; i < 12; i++) { d += a[i] * b[i]; n1 += a[i] * a[i]; n2 += b[i] * b[i]; } return n1 && n2 ? d / Math.sqrt(n1 * n2) : 0; };

/** Attaques nettes (s) d'après l'énergie de `activity` (trames de 10 ms). */
function attacks(act) {
  const R = act.rms, hp = act.hop, att = [];
  for (let i = 5; i < R.length; i++) {
    const prev = (R[i - 1] + R[i - 2] + R[i - 3] + R[i - 4] + R[i - 5]) / 5;
    if (R[i] > act.thr && R[i] > 2 * prev && (!att.length || i - att[att.length - 1] > 0.1 / hp)) att.push(i);
  }
  return att.map((i) => i * hp).filter((t) => t >= act.start - 0.05 && t <= act.end + 0.05);
}

/**
 * Le temps qui explique le mieux tes attaques : pour chaque durée de temps possible (1 ms près), part des attaques
 * qui tombent sur la grille partant de ta première note. On garde la plus lente qui les explique (presque) toutes,
 * puis on l'affine par moindres carrés. null si le jeu n'a pas de pulsation nette.
 */
function fitBeat(act, dur) {
  const on = attacks(act);
  if (on.length < 5) return null;
  const t0 = on[0], rel = on.map((t) => t - t0);
  const score = (P) => { let s = 0; for (const r of rel) { const d = r - Math.round(r / P) * P; s += Math.exp(-((d / 0.022) ** 2)); } return s / rel.length; };
  let best = 0;
  const cand = [];
  for (let P = 0.25; P <= 1.6; P += 0.001) { const sc = score(P); cand.push([P, sc]); if (sc > best) best = sc; }
  if (best < 0.6) return null;
  // la plus lente qui explique presque autant d'attaques que la meilleure
  let P = cand.filter(([, sc]) => sc >= best * 0.92).reduce((m, v) => (v[0] > m ? v[0] : m), 0);
  // tempo raisonnable
  while (60 / P > 200) P *= 2;
  while (60 / P < 55 && P / 2 >= 0.25) P /= 2;
  // affinage : droite des moindres carrés sur les attaques proches de la grille
  const pts = rel.map((r) => [Math.round(r / P), r]).filter(([k, r]) => Math.abs(r - k * P) < P * 0.2);
  if (pts.length >= 4) {
    const n = pts.length; let sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (const [k, r] of pts) { sx += k; sy += r; sxx += k * k; sxy += k * r; }
    const slope = (n * sxy - sx * sy) / (n * sxx - sx * sx);
    if (slope > 0 && Math.abs(slope - P) / P < 0.03) P = slope;
  }
  return { period: P, score: best };
}

/**
 * Suite jouée plusieurs fois (jeu libre) : la durée d'un tour se mesure directement sur la répétition
 * (accords qui reviennent, puis attaques au centième près), bien plus juste qu'un tempo estimé
 * (une erreur de 5 % sur le tempo = un temps en trop sur 4 mesures).
 */
async function repeatLength(seg, env, fps) {
  const dur = seg.length / ANALYSIS_SR;
  if (dur < 4) return null;
  const { frames, fps: cf } = await chromaFrames(seg, 55, 1800);
  const nrm = frames.map((c) => { let n = 0; for (const v of c) n += v * v; n = Math.sqrt(n) || 1; return c.map((v) => v / n); });
  const lo = Math.round(1.6 * cf), hi = Math.floor((dur / 1.8) * cf);
  if (hi <= lo) return null;
  const sim = [];
  for (let L = lo; L <= hi; L++) {
    let s = 0, n = 0;
    for (let i = 0; i + L < nrm.length; i++) { let d = 0; for (let k = 0; k < 12; k++) d += nrm[i][k] * nrm[i + L][k]; s += d; n++; }
    sim.push([L, n ? s / n : 0]);
  }
  const mx = Math.max(...sim.map((v) => v[1]));
  const med = [...sim.map((v) => v[1])].sort((p, q) => p - q)[sim.length >> 1];
  // une vraie répétition ressort nettement du reste (pas juste « des accords voisins »)
  if (mx < 0.9 || (mx - med) / Math.max(1e-6, 1 - med) < 0.5) return null;
  // le plus petit décalage qui revient presque aussi bien (les multiples 2T, 3T reviennent aussi)
  const peaks = sim.filter(([L, v], i) => v >= mx - 0.025 && v >= (sim[i - 1]?.[1] ?? 0) && v >= (sim[i + 1]?.[1] ?? 0));
  if (!peaks.length) return null;
  const T0 = peaks[0][0] / cf;
  // affinage sur les attaques (23 ms), ±5 %
  const e = env, a = Math.round(T0 * 0.95 * fps), b = Math.round(T0 * 1.05 * fps);
  let best = -1, bl = Math.round(T0 * fps); const sc = [];
  for (let L = a; L <= b; L++) {
    let s = 0, n1 = 0, n2 = 0;
    for (let i = 0; i + L < e.length; i++) { s += e[i] * e[i + L]; n1 += e[i] * e[i]; n2 += e[i + L] * e[i + L]; }
    const v = n1 && n2 ? s / Math.sqrt(n1 * n2) : 0;
    sc[L - a] = v;
    if (v > best) { best = v; bl = L; }
  }
  let Lf = bl; const k = bl - a;
  if (k > 0 && k < sc.length - 1) { const y0 = sc[k - 1], y1 = sc[k], y2 = sc[k + 1], d = y0 - 2 * y1 + y2; if (d) Lf = bl + 0.5 * (y0 - y2) / d; }
  // les attaques doivent revenir elles aussi (sinon : même tonalité, mais pas la même phrase)
  return best > 0.55 ? Lf / fps : null;
}

/**
 * Analyse complète d'une première boucle jouée librement (deux appuis).
 * x : signal mono, sr : sa fréquence. Rend { start, bpm, beatsPerBar, bars, loopLen, chords, key, twice } ou { error }.
 * opts.bpm / opts.bars / opts.beatsPerBar forcent une valeur (réglage à la main après coup).
 */
export async function analyzeFirstLoop(x, sr, opts = {}) {
  const act = activity(x, sr, { startTaps: opts.start == null });
  if (!act || act.end - act.start < 0.6) return { error: 'Je n’ai presque rien entendu : vérifie l’entrée choisie et son volume.' };
  muteTaps(x, sr, act.taps);
  // début imposé (enregistrement au métronome : le « Go » est le premier temps)
  if (opts.start != null) act.start = opts.start;
  const beatsPerBar = opts.beatsPerBar || 4;
  const x22 = await resample(x, sr, ANALYSIS_SR);
  const a22 = Math.floor(act.start * ANALYSIS_SR), e22 = Math.min(x22.length, Math.ceil(act.end * ANALYSIS_SR));
  const seg = x22.subarray(a22, e22);
  const { env, fps } = await onsetEnvelope(seg);
  // tempo : la grille de temps partant de ta première note qui tombe le mieux sur tes attaques
  let bpm = opts.bpm || combTempo(env, fps) || estimateTempo(env, fps);
  // temps détectés, puis période affinée par régression (plus juste que le pas de l'autocorrélation)
  let period = 60 / bpm;
  // affinage : chaque attaque proche d'un temps (pic interpolé), puis droite des moindres carrés
  if (!opts.bpm) {
    const p = period * fps, pts = [];
    let mx0 = 0; for (const v of env) mx0 = Math.max(mx0, v);
    for (let k = 0; k * p < env.length - 2; k++) {
      const c = k * p, lo = Math.max(1, Math.round(c - p * 0.2)), hi = Math.min(env.length - 2, Math.round(c + p * 0.2));
      let bi = -1; for (let i = lo; i <= hi; i++) if (bi < 0 || env[i] > env[bi]) bi = i;
      if (bi < 0 || env[bi] < mx0 * 0.25) continue;
      const a0 = env[bi - 1], b0 = env[bi], c0 = env[bi + 1], d = a0 - 2 * b0 + c0;
      pts.push([k, bi + (d ? 0.5 * (a0 - c0) / d : 0)]);
    }
    if (pts.length >= 6) {
      const n = pts.length; let sx = 0, sy = 0, sxx = 0, sxy = 0;
      for (const [x, y] of pts) { sx += x; sy += y; sxx += x * x; sxy += x * y; }
      const slope = (n * sxy - sx * sy) / (n * sxx - sx * sx) / fps;
      if (Math.abs(slope - period) / period < 0.05) period = slope;
    }
  }
  bpm = 60 / period;
  let fitted = false;
  // Jeu libre : grille de temps calée sur tes attaques, au millième près (l'estimation globale peut se tromper
  // de quelques % : sur 4 mesures, ça fait un raccord qui tombe à côté).
  if (!opts.bpm && act.rms) {
    const fit = fitBeat(act, x.length / sr);
    if (fit) { period = fit.period; bpm = 60 / period; fitted = true; }
  }
  // dernière attaque nette : la dernière mesure va jusqu'à la barre qui suit
  let mx = 0; for (const v of env) mx = Math.max(mx, v);
  let lastOn = 0;
  for (let i = env.length - 1; i >= 0; i--) if (env[i] > mx * 0.3) { lastOn = i / fps; break; }
  let barDur = period * beatsPerBar;
  // jeu libre : la dernière attaque, juste avant ton appui, est-elle la reprise de la toute première (« toum… toum ») ?
  // Alors c'est le départ du tour suivant : le tour s'arrête pile dessus (comme sur une pédale de boucle).
  let endOnRepeat = null;
  if (!opts.bpm && !opts.bars && act.rms) {
    // attaques d'après l'énergie (trames de 10 ms) : nette montée au-dessus du seuil
    const R = act.rms, hp = act.hop, att = [];
    for (let i = 5; i < R.length; i++) {
      const prev = (R[i - 1] + R[i - 2] + R[i - 3] + R[i - 4] + R[i - 5]) / 5;
      if (R[i] > act.thr && R[i] > 2 * prev && (!att.length || i - att[att.length - 1] > 0.12 / hp)) att.push(i);
    }
    const t0 = act.start, tEnd = x.length / sr;
    const last = att.length ? att[att.length - 1] * hp : 0;
    // la reprise est juste avant ton appui (moins de 0,6 s de son après elle) et au moins 1,2 s après le début
    if (att.length >= 3 && last - t0 > 1.2 && tEnd - last < 0.6) {
      const prof = (t) => { const s0 = Math.max(0, Math.round((t - act.start) * ANALYSIS_SR)), N = 2048, out = [];
        for (let k = 0; k < 28; k++) { const f = 70 * Math.pow(2, k / 4); const w = 2 * Math.PI * f / ANALYSIS_SR; let re = 0, im = 0;
          for (let i = 0; i < N && s0 + i < seg.length; i++) { const v = seg[s0 + i] * (0.5 - 0.5 * Math.cos(2 * Math.PI * i / N)); re += v * Math.cos(w * i); im -= v * Math.sin(w * i); }
          out.push(Math.hypot(re, im)); }
        return out; };
      const pa = prof(t0), pb = prof(last);
      let d = 0, na = 0, nb = 0; for (let k = 0; k < pa.length; k++) { d += pa[k] * pb[k]; na += pa[k] * pa[k]; nb += pb[k] * pb[k]; }
      const sim = na && nb ? d / Math.sqrt(na * nb) : 0;
      const lv = (t) => { const i = Math.round(t / hp); let m = 0; for (let k = i; k < Math.min(R.length, i + 10); k++) m = Math.max(m, R[k]); return m; };
      if (sim > 0.95 && lv(last) > 0.6 * lv(t0)) endOnRepeat = last - t0;
    }
  }
  if (endOnRepeat) {
    const b2 = Math.max(1, Math.round(endOnRepeat / barDur));
    const p2 = endOnRepeat / (b2 * beatsPerBar);
    if (60 / p2 >= 40 && 60 / p2 <= 220) { period = p2; barDur = p2 * beatsPerBar; bpm = 60 / p2; lastOn = endOnRepeat - 0.07; }
    else endOnRepeat = null;
  }
  let bars = opts.bars || (endOnRepeat ? Math.max(1, Math.round(endOnRepeat / barDur)) : Math.max(1, Math.ceil(lastOn / barDur + 0.06)));
  // longueur raisonnable : tours de 1, 2, 3, 4, 6, 8, 12 ou 16 mesures de préférence
  if (!opts.bars && !endOnRepeat) {
    const nice = [1, 2, 3, 4, 6, 8, 12, 16];
    const near = nice.reduce((b, v) => (Math.abs(v - bars) < Math.abs(b - bars) ? v : b), nice[0]);
    if (Math.abs(near - bars) <= 1 && near >= Math.ceil(lastOn / barDur) && near * barDur - (act.end - act.start) < 0.5 * barDur) bars = near;
    // jeu libre sans pulsation nette (voix, phrase chantée…) : la fin tombait loin après ta dernière note,
    // d'où 2-3 s de blanc à chaque tour. On fait finir le tour juste après le son (tempo ajusté en conséquence).
    const avail = x.length / sr - act.start; // ce qui a vraiment été enregistré après ta première note
    const soundLen = Math.min(act.end - act.start, avail);
    const trailing = bars * barDur - soundLen;
    // trop de blanc à la fin, ou un tour plus long que ce qui a été enregistré (fin muette)
    if (!opts.bpm && (trailing > Math.max(0.8, 0.4 * barDur) || bars * barDur > avail + 0.05)) {
      const target = Math.min(soundLen + 0.2, avail);
      const b2 = Math.max(1, Math.round(target / barDur));
      period = target / (b2 * beatsPerBar);
      if (60 / period >= 40 && 60 / period <= 220) { bars = b2; barDur = period * beatsPerBar; bpm = 60 / period; }
      else period = barDur / beatsPerBar;
    }
  }
  const loopLen = bars * barDur;
  const grid = Array.from({ length: bars * beatsPerBar + 1 }, (_, i) => i * period);
  const barInfo = await barChords(seg, grid, beatsPerBar, bars);
  const chords = barInfo.map((b) => b.chords);
  const key = keyOf(chords.flat().filter(Boolean));
  // la suite jouée deux fois ? (première moitié ≈ seconde moitié)
  let twice = false;
  if (bars >= 2 && bars % 2 === 0) {
    const h = bars / 2; let s = 0;
    for (let b = 0; b < h; b++) s += cos(barInfo[b].chroma, barInfo[b + h].chroma);
    twice = s / h > 0.9;
  }
  // jeu libre, suite jouée plusieurs fois : tour mesuré sur la répétition elle-même
  if (!opts.bpm && !opts.bars) {
    const T = await repeatLength(seg, env, fps).catch(() => null);
    const n = T ? Math.floor((act.end - act.start) / T + 0.12) : 0;
    if (T && n >= 2 && n <= 4 && T >= 2) {
      // nombre de mesures du tour : celui qui donne le tempo le plus proche de l'estimation
      // nombre de mesures du tour : la grille de temps qui tombe le mieux sur tes attaques (4 mesures un peu favorisées)
      let me = 0; for (const v of env) me += v; me = me / env.length || 1;
      const comb = (per) => { const p = per * fps; let sm = 0, k = 0; for (let x = 0; x < env.length - 1; x += p, k++) { const i = Math.round(x); sm += Math.max(env[i - 1] || 0, env[i], env[i + 1] || 0); } return k ? sm / k / me : 0; };
      let c = null;
      // la grille calée sur tes attaques dit déjà combien de mesures fait le tour
      if (fitted) { const vf = T / (period * beatsPerBar), vr = [1, 2, 3, 4, 6, 8, 12, 16].find((v) => Math.abs(vf - v) / v < 0.12); if (vr) c = { v: vr, b: (60 * vr * beatsPerBar) / T, sc: Infinity }; }
      if (!c) for (const v of [1, 2, 3, 4, 6, 8, 12, 16]) {
        const b = (60 * v * beatsPerBar) / T;
        if (b < 55 || b > 190) continue;
        const prior = Math.exp(-0.5 * (Math.log2(b / 100) / 0.6) ** 2) * (v === 4 ? 1.12 : v === 2 || v === 8 ? 1.04 : 1);
        const sc = comb(60 / b) * prior;
        if (!c || sc > c.sc) c = { v, b, sc };
      }
      if (c) {
        const per = T / (c.v * beatsPerBar);
        const index = n >= 3 ? n - 2 : n - 1;
        const off = index * T;
        const grid2 = Array.from({ length: c.v * beatsPerBar + 1 }, (_, i) => off + i * per);
        const info = await barChords(seg, grid2, beatsPerBar, c.v);
        const cch = info.map((x) => x.chords);
        const ck = keyOf(cch.flat().filter(Boolean));
        return { start: act.start, end: act.end, taps: act.taps, bpm: 60 / per, period: per, beatsPerBar, bars: n * c.v, loopLen: T, chords: cch, key: ck || key, twice: false, density: 0,
          cycle: { bars: c.v, count: n, index, start: act.start + off, chords: cch, measured: true },
          full: { bpm, bars, chords, start: act.start } };
      }
    }
  }
  // suite jouée plusieurs fois ? Le 1er tour sert à se lancer : on garde un tour du milieu
  // (ou le dernier s'il n'y en a que deux), qui démarre avec la résonance du tour d'avant.
  let cycle = null;
  if (bars >= 2 && !opts.bpm) {
    const sims = {};
    for (const c of [1, 2, 3, 4, 6, 8, 12, 16]) {
      if (c >= bars || Math.floor(bars / c) < 2) continue;
      let sm = 0, n = 0;
      for (let b = 0; b + c < bars; b++) { sm += cos(barInfo[b].chroma, barInfo[b + c].chroma); n++; }
      sims[c] = n ? sm / n : 0;
    }
    const mx = Math.max(0, ...Object.values(sims));
    const c = [4, 8, 2, 6, 3, 1, 12, 16].find((v) => sims[v] != null && sims[v] >= 0.93 && sims[v] >= mx - 0.03 && Math.floor(bars / v) <= 4 && v >= 2);
    if (c) {
      const count = Math.floor(bars / c), index = count >= 3 ? count - 2 : count - 1;
      cycle = { bars: c, count, index, start: act.start + index * c * barDur, chords: chords.slice(index * c, (index + 1) * c) };
    }
  }
  // densité de jeu (attaques par temps) : aide à choisir le style d'accompagnement
  let peaks = 0; for (let i = 1; i < env.length - 1; i++) if (env[i] > mx * 0.25 && env[i] >= env[i - 1] && env[i] > env[i + 1]) peaks++;
  const density = peaks / Math.max(1, (seg.length / ANALYSIS_SR) / period);
  return { start: act.start, end: act.end, taps: act.taps, cycle, endOnRepeat, full: { bpm, bars, chords, start: act.start }, bpm, period, beatsPerBar, bars, loopLen, chords, key, twice, density };
}

/** Accords et tonalité d'une boucle déjà calée (après réglage à la main). */
export async function chordsOfLoop(x, sr, bpm, beatsPerBar, bars) {
  const x22 = await resample(x, sr, ANALYSIS_SR);
  const period = 60 / bpm;
  const grid = Array.from({ length: bars * beatsPerBar + 1 }, (_, i) => i * period);
  const info = await barChords(x22, grid, beatsPerBar, bars);
  const chords = info.map((b) => b.chords);
  return { chords, key: keyOf(chords.flat().filter(Boolean)) };
}

/** Attaques d'un signal (secondes) : pour mesurer la latence au calibrage. */
export function onsets(x, sr) {
  const { rms, hop } = rmsFrames(x, sr, 0.002);
  const noise = Math.max(1e-5, pct(rms, 0.3));
  const loud = pct(rms, 0.99);
  const thr = Math.max(noise * 6, loud * 0.25);
  const out = [];
  let last = -1;
  for (let i = 1; i < rms.length; i++) if (rms[i] > thr && rms[i - 1] <= thr && (last < 0 || (i - last) * hop > 0.2)) { out.push(i * hop); last = i; }
  return out;
}
