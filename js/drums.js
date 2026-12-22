// MusiMix — partie Batterie : ce qui ne dépend pas de l'écran.
// · feuille de route : parties du morceau en mesures, arrêts et breaks repérés dans la piste batterie ;
// · grille du clic : temps suivis de près dans l'audio (song.liveBeats), débuts de mesure de l'horloge maître ;
// · rythmes à jouer (MIDI, partition, rythme simple) et jugement des frappes.

import { DRUMS } from './accomp.js';

// ─────────────────────────────────────────────── éléments de la batterie ──
// gm : note jouée par MusiMix ; map : notes reconnues (norme General MIDI + modules Roland, Alesis, Yamaha)
export const LANES = [
  { id: 'crash', name: 'Crash', short: 'Crash', gm: 49, map: [49, 52, 55, 57], color: '#ff8a4c' },
  { id: 'hihat', name: 'Charleston', short: 'Charley', gm: 42, map: [42, 44, 46, 22, 26, 21, 23, 54], color: '#ffb52e' },
  { id: 'snare', name: 'Caisse claire', short: 'Claire', gm: 38, map: [38, 40, 37, 39, 33, 34], color: '#ff62b6' },
  { id: 'kick', name: 'Grosse caisse', short: 'Grosse c.', gm: 36, map: [36, 35], color: '#b8a5ff' },
  { id: 'tom1', name: 'Tom aigu', short: 'Tom 1', gm: 48, map: [48, 50], color: '#3fd3dc' },
  { id: 'tom2', name: 'Tom médium', short: 'Tom 2', gm: 45, map: [45, 47], color: '#58b8ff' },
  { id: 'tom3', name: 'Tom basse', short: 'Tom 3', gm: 43, map: [41, 43, 58], color: '#7aa7ff' },
  { id: 'ride', name: 'Ride', short: 'Ride', gm: 51, map: [51, 53, 59, 56], color: '#8fe08a' },
];
const DEFAULT_MAP = Object.fromEntries(LANES.flatMap((l) => l.map.map((n) => [n, l.id])));
const OPEN_HATS = [46, 26];
const KIT_KEY = 'mmx-kit-map';

export function kitMap() { try { return JSON.parse(localStorage.getItem(KIT_KEY) || '{}') || {}; } catch { return {}; } }
export function saveKitMap(m) { try { if (m) localStorage.setItem(KIT_KEY, JSON.stringify(m)); else localStorage.removeItem(KIT_KEY); } catch { /* */ } }
/** Note MIDI → élément ('snare'…) ; ce que le batteur a appris à MusiMix passe avant la norme. */
export const laneOf = (note, custom = null) => custom?.[note] || DEFAULT_MAP[note] || null;

// ─────────────────────────────────────────────────────── grille du clic ──

const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : 0; };
const nearest = (arr, t) => {
  let lo = 0, hi = arr.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (arr[m] < t) lo = m + 1; else hi = m; }
  return lo > 0 && (lo >= arr.length || t - arr[lo - 1] <= arr[lo] - t) ? lo - 1 : lo;
};

/**
 * L'analyse date les temps à une trame près (~±12 ms) : inaudible pour des accords, gênant pour un clic.
 * Chaque temps est replacé sur la droite qui passe au mieux par ses voisins (±5) ; le tempo qui bouge est suivi.
 * Là où les temps ne sont pas alignés (point d'orgue, coupure), on garde ceux de l'analyse.
 */
export function smoothBeats(beats, half = 5) {
  return beats.map((t, i) => {
    const a = Math.max(0, i - half), z = Math.min(beats.length - 1, i + half), n = z - a + 1;
    if (n < 5) return t;
    let sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (let k = a; k <= z; k++) { const x = k - i, y = beats[k] - t; sx += x; sy += y; sxx += x * x; sxy += x * y; }
    const b = (n * sxy - sx * sy) / (n * sxx - sx * sx), c = (sy - b * sx) / n;
    for (let k = a; k <= z; k++) if (Math.abs(beats[k] - t - c - b * (k - i)) > 0.04) return t;
    return t + c;
  });
}

/**
 * Temps du clic : ceux suivis dans l'audio quand ils existent (le tempo du disque bouge), sinon l'horloge maître.
 * Le 1er temps vient toujours de l'horloge maître. Retourne { beats, downbeats, swing, live }.
 */
export function clickGrid(song, ck) {
  const base = { beats: ck?.beats || [], downbeats: ck?.bars || [], swing: 0.5, live: false };
  const lb = song.liveBeats;
  if (lb?.v !== 4 || !(lb.beats?.length > 8) || !(base.beats.length > 8)) return base;
  const gap = (b) => median(b.slice(1).map((x, i) => x - b[i]));
  const per = gap(lb.beats), ref = gap(base.beats);
  if (Math.abs(per / ref - 1) > 0.08) return base; // mesures doublées ou divisées à la main : l'horloge fait foi
  const bpb = ck.bpb || 4, beats = smoothBeats(lb.beats);
  // chaque début de mesure « vote » pour le temps le plus proche
  const votes = new Array(bpb).fill(0), hit = new Set();
  for (const b of base.downbeats) {
    const i = nearest(beats, b);
    if (Math.abs(beats[i] - b) < per * 0.35) { votes[i % bpb]++; hit.add(i); }
  }
  const n = votes.reduce((a, b) => a + b, 0), best = votes.indexOf(Math.max(...votes));
  if (n < base.downbeats.length * 0.5) return base;
  const downbeats = votes[best] >= n * 0.8 ? beats.filter((_, i) => i % bpb === best) : beats.filter((_, i) => hit.has(i));
  return { beats, downbeats, swing: lb.swing || 0.5, live: true };
}

// ─────────────────────────────────────────────────────── feuille de route ──

/**
 * Parties du morceau comptées en mesures.
 * sections : [{ label, kind, t }] (temps des paroles) ; off : décalage des paroles (s) ; bars : débuts de mesure ; dur : durée.
 * Retourne { blocks: [{ label, kind, a, n }], bars, dur } — a = 1re mesure, n = nombre de mesures.
 */
export function roadmap({ sections = [], off = 0, bars = [], dur = 0, drums = null }) {
  if (bars.length < 2) return { blocks: [], bars, dur };
  const gap = median(bars.slice(1).map((x, i) => x - bars[i]));
  // une dernière « mesure » qui dépasse la fin du morceau de plus de moitié ne compte pas
  const total = bars.filter((b) => !dur || dur - b > gap * 0.4).length;
  let marks = [];
  for (const s of [...sections].sort((x, y) => x.t - y.t)) {
    const a = Math.min(total - 1, nearest(bars, s.t - off));
    if (marks.length && marks[marks.length - 1].a === a) marks.pop();
    marks.push({ label: s.label || 'Partie', kind: s.kind || '', a });
  }
  if (!marks.length) {
    // pas de parties dans la grille : blocs de 8 mesures, coupés aussi aux entrées de la batterie
    const cut = new Set();
    for (let i = 0; i < total; i += 8) cut.add(i);
    const sil = new Set(drums?.silent || []);
    if (sil.has(0)) { let i = 0; while (sil.has(i)) i++; if (i < total) { cut.clear(); cut.add(0); for (let k = i; k < total; k += 8) cut.add(k); } }
    const c = [...cut].sort((x, y) => x - y);
    marks = c.map((a, i) => ({ a, kind: '', auto: true, label: `Mesures ${a + 1}–${(c[i + 1] ?? total)}` }));
  } else if (marks[0].a > 0) marks.unshift({ label: 'Intro', kind: 'intro', a: 0 });
  const blocks = marks.map((m, i) => ({ ...m, n: (marks[i + 1]?.a ?? total) - m.a }));
  return { blocks, bars: bars.slice(0, total), dur };
}

/** Où en est-on ? t = temps de l'audio. */
export function roadAt(road, t, bpb = 4) {
  const { bars, blocks } = road;
  let lo = 0, hi = bars.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (bars[m] <= t + 0.01) lo = m + 1; else hi = m; }
  const bar = lo - 1;
  if (bar < 0) return { bar: -1, beat: -1, block: -1, left: 0 };
  const end = bars[bar + 1] ?? road.dur ?? bars[bar] + 2;
  const beat = Math.min(bpb - 1, Math.max(0, Math.floor(((t + 0.01 - bars[bar]) / Math.max(0.1, end - bars[bar])) * bpb)));
  let block = blocks.length - 1;
  while (block > 0 && blocks[block].a > bar) block--;
  const b = blocks[block];
  return { bar, beat, block, left: b ? b.a + b.n - bar : 0 };
}

/** Prochain événement de la batterie dans les 2 mesures : { text, kind } ou null. */
export function roadAlert(drums, bar, total) {
  if (!drums) return null;
  const sil = drums._s || (drums._s = new Set(drums.silent)), fil = drums._f || (drums._f = new Set(drums.fills));
  const inn = (n) => (n === 1 ? 'à la prochaine mesure' : `dans ${n} mesures`);
  if (sil.has(bar)) {
    let k = bar; while (sil.has(k)) k++;
    return k >= total ? { kind: 'stop', text: 'Batterie : silence jusqu’à la fin' } : { kind: 'in', text: `Silence · tu entres ${inn(k - bar)}` };
  }
  if (fil.has(bar)) return { kind: 'fill', text: 'Break !' };
  for (let n = 1; n <= 2; n++) {
    if (sil.has(bar + n) && bar + n < total) {
      let k = bar + n; while (sil.has(k)) k++;
      return { kind: 'stop', text: k >= total ? `Fin de la batterie ${inn(n)}` : `Arrêt ${inn(n)} (${k - bar - n} mes.)` };
    }
    if (fil.has(bar + n)) return { kind: 'fill', text: `Break ${inn(n)}` };
  }
  return null;
}

const F_SR = 22050, HOP = 128;

/** Attaques par bande (grave, médium, aigu) d'un signal mono à 22 050 Hz, par tranche de ~6 ms. */
function bandFlux(x) {
  const lp = (fc) => 1 - Math.exp((-2 * Math.PI * fc) / F_SR);
  const a1 = lp(130), a2 = lp(1800), n = Math.floor(x.length / HOP);
  const out = [new Float32Array(n), new Float32Array(n), new Float32Array(n)], rms = new Float32Array(n);
  let l1 = 0, l2 = 0, m1 = 0, m2 = 0;
  const prev = [0, 0, 0];
  for (let f = 0; f < n; f++) {
    let e0 = 0, e1 = 0, e2 = 0, e = 0;
    for (let i = f * HOP; i < (f + 1) * HOP; i++) {
      const v = x[i];
      l1 += a1 * (v - l1); l2 += a1 * (l1 - l2);
      m1 += a2 * (v - m1); m2 += a2 * (m1 - m2);
      const mid = m2 - l2, hi = v - m2;
      e0 += l2 * l2; e1 += mid * mid; e2 += hi * hi; e += v * v;
    }
    [e0, e1, e2].forEach((q, b) => { const r = Math.sqrt(q / HOP); out[b][f] = Math.max(0, r - prev[b]); prev[b] = prev[b] * 0.75 > r ? prev[b] * 0.75 : r; });
    rms[f] = Math.sqrt(e / HOP);
  }
  return { flux: out, rms, fps: F_SR / HOP };
}

/** x : piste batterie mono à 22 050 Hz ; bars : débuts de mesure. Retourne { silent: [mesures], fills: [mesures] }. */
export function analyzeDrumBars(x, bars, dur) {
  const { flux, rms, fps } = bandFlux(x);
  const N = bars.length, S = 16, gap = median(bars.slice(1).map((b, i) => b - bars[i])) || 2;
  const feat = [];
  for (let b = 0; b < N; b++) {
    const a = bars[b] - 0.03, z = Math.min(bars[b + 1] ?? bars[b] + gap, dur || Infinity) - 0.03;
    const pat = [new Float32Array(S), new Float32Array(S), new Float32Array(S)];
    let e = 0, c = 0;
    for (let f = Math.max(0, Math.round(a * fps)); f < Math.min(rms.length, Math.round(z * fps)); f++) {
      const st = Math.min(S - 1, Math.max(0, Math.floor(((f / fps - a) / (z - a)) * S)));
      for (let k = 0; k < 3; k++) if (flux[k][f] > pat[k][st]) pat[k][st] = flux[k][f];
      e += rms[f] * rms[f]; c++;
    }
    feat.push({ pat, rms: Math.sqrt(e / Math.max(1, c)), hit: pat.reduce((s, p) => s + p.reduce((u, v) => u + v, 0), 0) });
  }
  // niveau de référence : les mesures où la batterie joue vraiment
  const hits = feat.map((f) => f.hit).sort((a, b) => a - b), ref = hits[Math.floor(hits.length * 0.8)] || 0;
  const lv = feat.map((f) => f.rms).sort((a, b) => a - b), refR = lv[Math.floor(lv.length * 0.8)] || 0;
  if (ref < 1e-3) return { silent: feat.map((_, i) => i), fills: [] };
  // un souffle de cymbale qui s'éteint n'est pas du jeu : il faut des attaques
  const quiet = feat.map((f) => f.hit < ref * 0.07 || f.rms < refR * 0.025);
  const silent = quiet.map((q, i) => (q ? i : -1)).filter((i) => i >= 0);
  // break : dans la 2e moitié de la mesure, bien plus de coups de caisse claire et de toms que d'habitude
  const half = (p) => { let s = 0; for (let i = S / 2; i < S; i++) s += p[i]; return s; };
  const mids = feat.flatMap((f, i) => (quiet[i] ? [] : [...f.pat[1]])).sort((a, b) => a - b);
  const loud = (mids[Math.floor(mids.length * 0.95)] || 0) * 0.35;
  const count = (p) => { let n = 0; for (let i = S / 2; i < S; i++) if (p[i] > loud) n++; return n; };
  const fills = [];
  for (let b = 0; b < N; b++) {
    if (quiet[b]) continue;
    const nb = [];
    for (let k = 1; k <= 6 && nb.length < 6; k++) for (const j of [b - k, b + k]) if (feat[j] && !quiet[j]) nb.push(feat[j]);
    if (nb.length < 3) continue;
    const e = half(feat[b].pat[1]), c = count(feat[b].pat[1]);
    if (e > 1.5 * median(nb.map((f) => half(f.pat[1]))) && c >= 2 + median(nb.map((f) => count(f.pat[1])))) fills.push(b);
  }
  // des « breaks » partout : c'est le jeu normal du morceau, on se tait
  return { silent, fills: fills.length > N * 0.25 ? [] : fills };
}

/** Analyse de la piste batterie d'un morceau (décodage compris). */
export async function analyzeDrumStem(blob, bars, dur) {
  const { decodeAt } = await import('./wav.js');
  const buf = await decodeAt(blob, F_SR);
  const x = new Float32Array(buf.length);
  for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < x.length; i++) x[i] += d[i] / buf.numberOfChannels; }
  return analyzeDrumBars(x, bars, dur);
}

// ─────────────────────────────────────────────────────── rythmes à jouer ──

const note = (t, lane, vel, open = false) => ({ t, lane, vel, open });

/** Notes MIDI de batterie [{ t, pitch, vel }] → notes par élément. */
export function notesFromGm(list) {
  const out = [];
  for (const n of list) { const l = laneOf(n.pitch); if (l) out.push(note(n.t, l, n.vel ?? 0.8, OPEN_HATS.includes(n.pitch))); }
  return dedupe(out);
}

function dedupe(notes) {
  notes.sort((a, b) => a.t - b.t);
  const last = {};
  return notes.filter((n) => { const ok = !(n.t - (last[n.lane] ?? -9) < 0.03); if (ok) last[n.lane] = n.t; return ok; });
}

/** Rythme simple posé sur les mesures du morceau (crash au début des parties, silences du disque respectés). */
export function grooveNotes({ style, grid, bpb = 4, road, drums }) {
  const pat = DRUMS[style] || DRUMS.pop, bars = grid.downbeats, beats = grid.beats;
  const starts = new Set((road?.blocks || []).filter((b) => !b.auto).map((b) => Math.round((road.bars[b.a] ?? 0) * 4)));
  const near = (t) => { const k = Math.round(t * 4); return starts.has(k) || starts.has(k - 1) || starts.has(k + 1); };
  const sil = new Set(drums?.silent || []);
  const quiet = (t) => { if (!road?.bars.length) return false; return sil.has(nearest(road.bars, t)); };
  const out = [];
  bars.forEach((a, i) => {
    const z = bars[i + 1] ?? a + (a - (bars[i - 1] ?? a - 2));
    if (quiet(a)) return;
    const bi = nearest(beats, a);
    const at = (x) => { // place dans la mesure, au plus près des vrais temps du disque
      const k = Math.floor(x), f = x - k, p = beats[bi + k], q = beats[bi + k + 1];
      return p != null && q != null && q <= z + 0.1 ? p + f * (q - p) : a + (x / bpb) * (z - a);
    };
    const crash = near(a);
    for (const [x, gm, v] of pat) {
      if (x >= bpb) continue;
      const l = laneOf(gm);
      if (crash && x === 0 && l === 'hihat') continue;
      out.push(note(at(x), l, v, gm === 46));
    }
    if (crash) out.push(note(at(0), 'crash', 0.85));
  });
  return dedupe(out);
}

// ─────────────────────────────────────────────────────── jugement ──

export const WINDOW = 0.12;                // s : au-delà, la frappe ne correspond pas à la note
export const PERFECT = 0.03, GOOD = 0.06;  // s

/**
 * Juge les frappes d'une partie de batterie. notes : [{ t, lane }] triées, ou [] en jeu libre
 * (alors chaque frappe est comparée à la double-croche, ou au triolet, la plus proche).
 */
export class Judge {
  constructor({ notes = [], grid = null, swap = false } = {}) {
    this.notes = notes.map((n) => ({ ...n, st: null }));
    this.grid = grid; this.swap = swap; // swap : charleston et ride interchangeables (rythmes simples)
    this.ptr = 0;
    this.clear();
  }
  get free() { return !this.notes.length; }
  clear() { this.dts = []; this.byLane = {}; this.extra = 0; }

  /** La lecture repart de t (saut, boucle) : les notes à venir sont de nouveau à jouer. */
  rewind(t) { for (const n of this.notes) if (n.t >= t - WINDOW) n.st = null; this.ptr = this.notes.findIndex((n) => n.t >= t - 0.001); if (this.ptr < 0) this.ptr = this.notes.length; }

  same(a, b) { return a === b || (this.swap && ((a === 'hihat' && b === 'ride') || (a === 'ride' && b === 'hihat'))); }

  /** Frappe de l'élément lane au temps t du morceau. Retourne { dt (s réelles, + = en retard), grade, note }. */
  hit(lane, t, rate = 1) {
    let dt, n = null;
    if (this.free) {
      dt = this.gridDelta(t);
      if (dt == null) return { dt: null, grade: 'free' };
      dt /= rate;
    } else {
      let bd = WINDOW;
      for (let i = this.lower(t - WINDOW * rate); i < this.notes.length && this.notes[i].t <= t + WINDOW * rate; i++) {
        const c = this.notes[i], d = Math.abs(t - c.t) / rate;
        if (!c.st && this.same(c.lane, lane) && d < bd) { bd = d; n = c; }
      }
      if (!n) { this.extra++; return { dt: null, grade: 'extra' }; }
      dt = (t - n.t) / rate;
    }
    const a = Math.abs(dt), grade = a <= PERFECT ? 'perfect' : a <= GOOD ? 'good' : dt < 0 ? 'early' : 'late';
    if (n) n.st = grade;
    this.dts.push(dt);
    const L = (this.byLane[lane] ||= { ok: 0, miss: 0, dts: [] });
    L.ok++; L.dts.push(dt);
    return { dt, grade, note: n };
  }

  lower(t) { let lo = 0, hi = this.notes.length; while (lo < hi) { const m = (lo + hi) >> 1; if (this.notes[m].t < t) lo = m + 1; else hi = m; } return lo; }

  /** Notes dépassées sans être jouées. */
  advance(t, rate = 1) {
    while (this.ptr < this.notes.length && this.notes[this.ptr].t < t - WINDOW * rate) {
      const n = this.notes[this.ptr++];
      if (!n.st) { n.st = 'miss'; (this.byLane[n.lane] ||= { ok: 0, miss: 0, dts: [] }).miss++; }
    }
  }

  gridDelta(t) {
    const b = this.grid?.beats;
    if (!b || b.length < 2) return null;
    let i = nearest(b, t);
    if (b[i] > t) i--;
    if (i < 0 || i >= b.length - 1) return null;
    const per = b[i + 1] - b[i], sw = this.grid.swing > 0.56;
    let best = null;
    for (const f of sw ? [0, 1 / 3, this.grid.swing, 1] : [0, 0.25, 0.5, 0.75, 1]) { const d = t - (b[i] + f * per); if (best == null || Math.abs(d) < Math.abs(best)) best = d; }
    return best;
  }

  /** Bilan : précision (%), écart moyen et régularité (écart-type), en ms. */
  stats() {
    const d = this.dts, n = d.length;
    const miss = Object.values(this.byLane).reduce((a, l) => a + l.miss, 0);
    const mean = n ? d.reduce((a, b) => a + b, 0) / n : 0;
    const sd = n > 1 ? Math.sqrt(d.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1)) : 0;
    return { n, miss, extra: this.extra, pct: n + miss ? Math.round((100 * n) / (n + miss)) : 0, mean: Math.round(mean * 1000), sd: Math.round(sd * 1000) };
  }
}

export const medianOf = median;
