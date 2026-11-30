// MusiMix — calage d'une tablature texte (sans rythme) sur l'audio du morceau.
// 1. La tab donne la suite des notes (corde + frette → hauteur) dans l'ordre, l'espacement du texte donne une idée des durées.
// 2. L'audio (piste guitare séparée si elle existe) donne, trame par trame (23 ms), l'énergie de chaque demi-ton (« pitchgram »)
//    et les attaques.
// 3. Alignement temporel dynamique (DTW) entre la suite de colonnes de la tab (notes qui sonnent, avec harmoniques) et le
//    pitchgram : début et fin libres (la tab peut commencer après l'intro de l'enregistrement).
// 4. Affinage : chaque note est posée sur l'attaque la plus nette autour du temps trouvé.

import { tokens } from './asciitab.js';
import FFT from './vendor/unblend/vendor/fft.js';

export const TS_SR = 22050;
const N = 4096, HOP = 512;
const LO = 38, HI = 96, NB = HI - LO + 1; // demi-tons MIDI analysés
const OPEN = { 6: [64, 59, 55, 50, 45, 40], 7: [64, 59, 55, 50, 45, 40, 35], 5: [43, 38, 33, 28, 23], 4: [43, 38, 33, 28] };
const tick = () => new Promise((r) => setTimeout(r, 0));
const O_ACT = { db: 24 }; // en dessous de (niveau courant − 24 dB) + 6 dB de transition : guitare « muette »

/** Événements (colonnes jouées) de la tab, dans l'ordre. { sys, col, g (colonne globale), pitches, soft } */
export function tabEvents(parsed) {
  const ev = [];
  let g0 = 0;
  const cols = [];
  parsed.systems.forEach((sys, si) => {
    const n = sys.rows.length;
    const open = n === 6 ? standardFrom(sys.strings) : (OPEN[n] || OPEN[6]);
    let w = Math.max(...sys.rows.map((r) => r.length));
    while (w > 1 && sys.rows.every((r) => (r[w - 1] || '-') === '-' || r[w - 1] === ' ')) w--;
    const at = new Map();
    sys.rows.forEach((row, s) => {
      const tk = tokens(row);
      tk.forEach((t, i) => {
        if (t.k !== 'n') return;
        const prev = tk[i - 1];
        const soft = prev && (prev.k === 'lig' || prev.k === 'sl') && prev.c === t.c - 1;
        const e = at.get(t.c) || { sys: si, col: t.c, g: g0 + t.c, pitches: [], strings: [], soft: true };
        if (!t.dead) { e.pitches.push(open[s] + +t.t); e.strings.push(s); }
        if (!soft) e.soft = false;
        at.set(t.c, e);
      });
    });
    [...at.values()].sort((a, b) => a.col - b.col).forEach((e) => ev.push(e));
    cols.push({ g0, w });
    g0 += w + 3;
  });
  return { ev, total: g0, cols };
}
// accordage : on part du standard (e B G D A E) ; noms de cordes non standards ignorés
function standardFrom() { return OPEN[6]; }

/** Pitchgram (log, demi-tons LO..HI) et nouveauté (attaques) d'un signal mono à TS_SR. */
export async function features(x, onProgress = () => {}) {
  const fft = new FFT(N);
  const win = new Float32Array(N).map((_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / N));
  const inp = new Float64Array(N), out = fft.createComplexArray();
  const T = Math.max(1, Math.floor((x.length - N) / HOP) + 1);
  // correspondance bin → demi-ton (avec partage entre deux demi-tons voisins)
  const map = [];
  for (let k = 1; k < N / 2; k++) {
    const f = (k * TS_SR) / N, m = 69 + 12 * Math.log2(f / 440);
    if (m < LO - 0.5 || m > HI + 0.5) continue;
    const r = Math.round(m), d = Math.abs(m - r);
    // résolution trop faible dans le grave : un bin peut couvrir 2 demi-tons
    map.push([k, r - LO, 1 - d]);
  }
  const P = new Float32Array(T * NB), on = new Float32Array(T), en = new Float32Array(T);
  const prev = new Float32Array(NB), tmp = new Float32Array(NB);
  for (let t = 0; t < T; t++) {
    const o = t * HOP;
    for (let i = 0; i < N; i++) inp[i] = (x[o + i] || 0) * win[i];
    fft.realTransform(out, inp);
    const row = P.subarray(t * NB, (t + 1) * NB);
    let ee = 0;
    for (const [k, b, w] of map) { if (b < 0 || b >= NB) continue; const m = Math.hypot(out[2 * k], out[2 * k + 1]); ee += m * m; row[b] = Math.max(row[b], m * w); }
    en[t] = ee;
    let fl = 0;
    for (let b = 0; b < NB; b++) tmp[b] = Math.log1p(row[b]);
    // blanchiment : on retire le « plancher » local (bruit, attaque large bande) → seuls les pics de hauteur restent
    for (let b = 0; b < NB; b++) {
      let m = 0, c = 0;
      for (let u = Math.max(0, b - 7); u <= Math.min(NB - 1, b + 7); u++) { m += tmp[u]; c++; }
      row[b] = Math.max(0, tmp[b] - m / c);
    }
    for (let b = 0; b < NB; b++) { const d = tmp[b] - prev[b]; if (d > 0) fl += d; prev[b] = tmp[b]; }
    on[t] = fl;
    if (t % 300 === 299) { onProgress(t / T); await tick(); }
  }
  // normalisation de la nouveauté (médiane locale retirée)
  const onN = new Float32Array(T);
  const R = 20;
  for (let t = 0; t < T; t++) {
    let s = 0, c = 0;
    for (let u = Math.max(0, t - R); u <= Math.min(T - 1, t + R); u++) { s += on[u]; c++; }
    onN[t] = Math.max(0, on[t] - (s / c) * 1.1);
  }
  let mx = 1e-9; for (let t = 0; t < T; t++) mx = Math.max(mx, onN[t]);
  for (let t = 0; t < T; t++) onN[t] /= mx;
  // activité de la guitare : 0 dans les silences (intro sans guitare, fuite d'autres instruments), 1 quand elle joue
  const lg = Array.from(en, (v) => Math.log10(v + 1e-9)).sort((a, b) => a - b);
  const ref = lg[Math.floor(lg.length * 0.8)];
  const act = new Float32Array(T);
  for (let t = 0; t < T; t++) { const d = ref - Math.log10(en[t] + 1e-9); act[t] = Math.max(0, Math.min(1, (O_ACT.db - d * 10) / 6)); }
  for (let t = 0; t < T; t++) onN[t] *= act[t];
  return { P, on: onN, act, T, NB, hop: HOP / TS_SR };
}

/** Gabarit (demi-tons) d'un ensemble de hauteurs, avec harmoniques. */
function template(pitches, weights) {
  const v = new Float32Array(NB);
  pitches.forEach((p, i) => {
    const w = weights ? weights[i] : 1;
    [[0, 1], [12, 0.6], [19, 0.4], [24, 0.3], [28, 0.2]].forEach(([iv, a]) => { const b = p + iv - LO; if (b >= 0 && b < NB) v[b] += w * a; });
  });
  return v;
}

/** Colonnes de la tab → vecteurs « ce qui sonne » (les cordes résonnent jusqu'à la note suivante, en s'atténuant). */
export function columnTemplates(tab) {
  const { ev, total } = tab;
  const M = total;
  const ring = new Map(); // corde → { p, g }
  const tpl = new Array(M);
  const isEv = new Uint8Array(M);
  const evAt = new Int32Array(M).fill(-1);
  let k = 0;
  for (let g = 0; g < M; g++) {
    while (k < ev.length && ev[k].g === g) {
      const e = ev[k];
      e.strings.forEach((s, i) => ring.set(`${e.sys}:${s}`, { p: e.pitches[i], g, s }));
      // une note jouée sur une corde coupe celle d'avant sur la même corde ; les cordes d'un autre système s'éteignent
      for (const [key, r] of ring) if (!key.startsWith(`${e.sys}:`)) ring.delete(key);
      isEv[g] = e.soft ? 1 : 2; evAt[g] = k;
      k++;
    }
    const ps = [], ws = [];
    for (const r of ring.values()) { const age = g - r.g; if (age > 40) continue; ps.push(r.p); ws.push(Math.exp(-age / 14)); }
    const v = template(ps, ws);
    let n = 0; for (let b = 0; b < NB; b++) n += v[b] * v[b];
    n = Math.sqrt(n);
    if (n > 0) for (let b = 0; b < NB; b++) v[b] /= n;
    tpl[g] = n > 0 ? v : null;
  }
  return { tpl, isEv, evAt, M };
}

/**
 * Cale la tab sur l'audio. Renvoie { times: [t par événement], conf (0..1), start, end }.
 * x : Float32Array mono à TS_SR.
 */
export const TS_OPT = { up: 0.6, onE: 0.35, onS: 0.12, onN: 0.15, win: 1.5, mu: 0.85, hpen: 0, gap: 0.05, lam: 1.2, onG: 0.5, bias: 0.04, jump: 0.4, jumpAuto: 1.2 };

/**
 * Reprises : une partie notée « x4 » est recopiée 4 fois ; une partie « à répéter tout au long » (repeat: 'loop')
 * garde une seule copie, que l'alignement peut rejouer autant de fois qu'il le faut (y compris après les parties suivantes).
 */
function unroll(parsed) {
  const systems = [], orig = [], pass = [];
  parsed.systems.forEach((sys, si) => {
    const n = typeof sys.repeat === 'number' ? sys.repeat : 1;
    for (let k = 0; k < n; k++) { systems.push(sys); orig.push(si); pass.push(k + 1); }
  });
  return { parsed: { systems }, orig, pass, loops: systems.map((sys) => sys.repeat === 'loop') };
}

export async function alignTab(parsedIn, x, { onProgress = () => {}, startAt = null, autoRepeat = true } = {}) {
  const O = TS_OPT;
  const U = unroll(parsedIn);
  const parsed = U.parsed;
  const tab = tabEvents(parsed);
  if (tab.ev.length < 4) throw new Error('Trop peu de notes dans la tablature');
  onProgress({ progress: 0.02, message: 'Écoute des notes de la guitare…' });
  const F = await features(x, (p) => onProgress({ progress: 0.02 + 0.5 * p, message: 'Écoute des notes de la guitare…' }));
  const { P, on, T } = F;
  // trames normalisées
  const Pn = new Float32Array(P.length);
  for (let t = 0; t < T; t++) {
    let n = 0; for (let b = 0; b < NB; b++) n += P[t * NB + b] ** 2;
    n = Math.sqrt(n) || 1;
    for (let b = 0; b < NB; b++) Pn[t * NB + b] = P[t * NB + b] / n;
  }
  const { tpl, isEv, evAt, M } = columnTemplates(tab);
  // on retire les colonnes « vides » consécutives au-delà de 2 (silences de texte) : séquence compacte
  const keep = [];
  let gap = 0;
  for (let g = 0; g < M; g++) { if (!isEv[g] && !tpl[g]) { if (++gap > 2) continue; } else gap = 0; keep.push(g); }
  const S = keep.length;
  // lignes de début et de fin de chaque système dans la séquence compacte
  const span = tab.cols.map(({ g0, w }) => {
    let a = -1, b = -1;
    for (let i = 0; i < S; i++) { if (keep[i] >= g0 && keep[i] < g0 + w + 3) { if (a < 0) a = i; b = i; } }
    return { a, b };
  });
  // retours possibles : début d'une partie en boucle ← fin de cette partie ou de n'importe quelle partie après elle
  const backTo = new Map(); // ligne de début → [lignes de fin]
  const endRows = new Set([S - 1]);
  // aucune reprise écrite : la tab est souvent notée une fois par partie alors que le morceau les rejoue.
  // On autorise alors à reprendre n'importe quelle partie (plus coûteux qu'une reprise écrite).
  const auto = autoRepeat && !parsedIn.systems.some((x) => x.repeat && x.repeat !== 1);
  const jumpCost = auto ? O.jumpAuto : O.jump;
  U.loops.forEach((lp, k) => {
    if (!(lp || (auto && parsed.systems[k].repeat !== 1)) || span[k].a < 0) return;
    const src = [];
    for (let j = k; j < span.length; j++) if (span[j].b >= 0) { src.push(span[j].b); endRows.add(span[j].b); }
    backTo.set(span[k].a, src);
  });
  onProgress({ progress: 0.55, message: 'Alignement de la tablature sur l’audio…' });
  // DTW, début et fin libres dans l'audio. Coût local = 1 − cos ; aux colonnes jouées, bonus d'attaque.
  const cost = (i, t) => {
    const g = keep[i], v = tpl[g];
    let c = 0.6;
    if (v) { let d = 0; const o = t * NB; for (let b = 0; b < NB; b++) d += v[b] * Pn[o + b]; c = 1 - d * F.act[t]; }
    if (isEv[g] === 2) c -= O.onE * on[t]; else if (isEv[g] === 1) c -= O.onS * on[t];
    else c += O.onN * on[t];
    return c;
  };
  // coût centré : une bonne correspondance rapporte (négatif), une mauvaise coûte → le chemin ne se « comprime » pas
  let mu = 0, nmu = 0;
  for (let k = 0; k < 4000; k++) { const i = (k * 7919) % S, t = (k * 104729) % T; mu += cost(i, t); nmu++; }
  mu /= nmu;
  const cst = (i, t) => cost(i, t) - mu * O.mu;
  // parcours trame par trame (les retours en arrière d'une partie en boucle viennent de la trame précédente)
  // dir : 0 diag, 1 haut (colonne suivante, même trame), 2 gauche (trame suivante), 3 départ, 4 retour au début d'une boucle
  const dir = new Uint8Array(S * T);
  const jumpFrom = new Map(); // i*T+t → ligne d'origine du retour
  let prev = new Float32Array(S).fill(1e9), cur = new Float32Array(S);
  const t0 = startAt != null ? Math.max(0, Math.round((startAt - 1) / F.hop)) : 0;
  let best = { v: 1e9, i: S - 1, t: 0 };
  for (let t = 0; t < T; t++) {
    for (let i = 0; i < S; i++) {
      const c = cst(i, t);
      let v, d;
      if (i === 0) { v = t < t0 ? 1e6 : Math.min(0, c); d = 3; }
      else {
        const a = t ? prev[i - 1] + c : 1e9, b = cur[i - 1] + c + O.up, l = t ? prev[i] + c + O.hpen : 1e9;
        if (a <= b && a <= l) { v = a; d = 0; } else if (b <= l) { v = b; d = 1; } else { v = l; d = 2; }
      }
      const srcs = t ? backTo.get(i) : null;
      if (srcs) for (const j of srcs) { const w = prev[j] + c + jumpCost; if (w < v) { v = w; d = 4; jumpFrom.set(i * T + t, j); } }
      cur[i] = v; dir[i * T + t] = d;
    }
    for (const r of endRows) if (cur[r] < best.v) best = { v: cur[r], i: r, t };
    [prev, cur] = [cur, prev];
    if (t % 300 === 0) { onProgress({ progress: 0.55 + 0.35 * (t / T), message: 'Alignement de la tablature sur l’audio…' }); await tick(); }
  }
  // chemin (fin libre : fin du texte, ou fin d'une partie jouée en boucle)
  const path = [];
  {
    let i = best.i, t = best.t;
    while (i >= 0 && t >= 0) {
      path.push([i, t]);
      const d = dir[i * T + t];
      if (d === 3) break;
      if (d === 0) { i--; t--; } else if (d === 1) i--; else if (d === 2) t--; else { i = jumpFrom.get(i * T + t); t--; }
    }
    path.reverse();
  }
  // passages : chaque arrivée sur une colonne jouée = une note, avec sa position « dépliée » (pour le tempo)
  const occ = []; // { e, frame, pos }
  {
    let pos = 0, lastI = -1, jumped = false;
    for (const [i, t] of path) {
      if (i === lastI) continue;
      if (lastI >= 0) { if (i > lastI) pos += keep[i] - keep[lastI]; else { pos += 3; jumped = true; } }
      lastI = i;
      const e = evAt[keep[i]];
      if (e >= 0) { occ.push({ e, frame: t, pos, jumped }); jumped = false; }
    }
  }
  onProgress({ progress: 0.92, message: 'Pose de chaque note sur son attaque…' });
  // ── 2e passe, note par note : chaque note choisit une trame à ±R autour du temps DTW ; on maximise
  //    « attaque sur ses hauteurs » + « attaque générale », avec un tempo qui varie doucement (pénalité sur l'écart
  //    au rythme attendu d'après l'espacement du texte et la pente locale du DTW).
  const nE = occ.length;
  if (nE < 4) throw new Error('La tablature ne semble pas suivre cet enregistrement');
  const est = Float64Array.from(occ, (o) => o.frame);
  const gOf = occ.map((o) => o.pos);
  const evOf = occ.map((o) => tab.ev[o.e]);
  const slope = new Float64Array(nE);
  for (let e = 0; e < nE; e++) {
    const a = Math.max(0, e - 10), b = Math.min(nE - 1, e + 10);
    const dg = gOf[b] - gOf[a];
    slope[e] = dg > 0 ? Math.max(0.3, Math.min(12, (est[b] - est[a]) / dg)) : 3;
  }
  const Rw = Math.round(O.win / F.hop), C = 2 * Rw + 1, G = Math.max(1, Math.round(O.gap / F.hop));
  // score d'attaque de chaque note à chaque trame candidate
  const sc = new Float32Array(nE * C);
  for (let e = 0; e < nE; e++) {
    const ps = evOf[e].pitches;
    let mx = 1e-6;
    for (let j = 0; j < C; j++) {
      const f = Math.round(est[e]) - Rw + j;
      if (f < 2 || f >= T) { sc[e * C + j] = -1; continue; }
      let hp = 0;
      for (const p of ps) for (const [iv, w] of [[0, 1], [12, 0.6], [19, 0.4]]) { const bb = p + iv - LO; if (bb >= 0 && bb < NB) hp += w * Math.max(0, P[f * NB + bb] - P[(f - 2) * NB + bb]); }
      sc[e * C + j] = hp; if (hp > mx) mx = hp;
    }
    for (let j = 0; j < C; j++) { const f = Math.round(est[e]) - Rw + j; if (sc[e * C + j] >= 0) sc[e * C + j] = sc[e * C + j] / mx + O.onG * (on[f] || 0); }
  }
  const V = new Float32Array(nE * C).fill(-1e9), BP = new Int16Array(nE * C);
  for (let j = 0; j < C; j++) V[j] = sc[j];
  for (let e = 1; e < nE; e++) {
    const dg = gOf[e] - gOf[e - 1];
    const exp = Math.max(G, dg * slope[e]);
    for (let j = 0; j < C; j++) {
      const f = Math.round(est[e]) - Rw + j;
      if (sc[e * C + j] < 0) continue;
      let best = -1e9, bj = 0;
      for (let i = 0; i < C; i++) {
        const pf = Math.round(est[e - 1]) - Rw + i, d = f - pf;
        if (d < G || V[(e - 1) * C + i] <= -1e8) continue;
        const r = Math.log(d / exp);
        const v = V[(e - 1) * C + i] - O.lam * r * r;
        if (v > best) { best = v; bj = i; }
      }
      if (best > -1e8) { V[e * C + j] = best + sc[e * C + j]; BP[e * C + j] = bj; }
    }
    if (e % 100 === 0) await tick();
  }
  let bj = 0;
  for (let j = 1; j < C; j++) if (V[(nE - 1) * C + j] > V[(nE - 1) * C + bj]) bj = j;
  const times = new Array(nE).fill(null);
  let ok = V[(nE - 1) * C + bj] > -1e8;
  for (let e = nE - 1; e >= 0; e--) {
    const f = ok ? Math.round(est[e]) - Rw + bj : Math.round(est[e]);
    times[e] = +(f * F.hop + O.bias).toFixed(3);
    if (ok) bj = BP[e * C + bj];
  }
  let sim = 0, nsim = 0;
  for (let e = 0; e < nE; e++) {
    const g = evOf[e].g, f = Math.round((times[e] - O.bias) / F.hop) + 2;
    if (tpl[g] && f < T) { let d = 0; for (let b = 0; b < NB; b++) d += tpl[g][b] * Pn[f * NB + b]; sim += d; nsim++; }
  }
  onProgress({ progress: 1, message: 'Terminé' });
  const conf = nsim ? sim / nsim : 0;
  // passage n° (1, 2, 3…) de chaque partie, pour l'afficher pendant la lecture
  const seen = new Map(), passes = [];
  let lastSys = -1;
  for (let e = 0; e < nE; e++) {
    const sy = evOf[e].sys, o = U.orig[sy];
    const lp = U.loops[sy] || (auto && parsed.systems[sy].repeat !== 1);
    if (sy !== lastSys || occ[e].jumped) {
      if (lp) seen.set(o, (seen.get(o) || 0) + 1);
      lastSys = sy;
    }
    passes.push(lp ? seen.get(o) : U.pass[sy]);
  }
  const loopN = Math.max(0, ...[...seen.values()]);
  const repeated = [...seen].filter(([, n]) => n > 1).map(([k, n]) => [k, n]);
  return {
    times, conf: +conf.toFixed(3), start: times.find((x) => x != null), end: [...times].reverse().find((x) => x != null),
    events: evOf.map((e, k) => [U.orig[e.sys], e.col, times[k], passes[k]]), loops: loopN, repeated, auto,
  };
}
