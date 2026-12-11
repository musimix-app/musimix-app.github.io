// MusiMix — accompagnement automatique : batterie, basse (et accords) joués d'après la grille,
// dans un style au choix, rendus avec la banque de sons MusiMix puis ajoutés au mixage comme pistes.
// Morceau sans audio ni minutage : la grille est d'abord posée sur un tempo (un accord = une mesure…),
// ce qui synchronise aussi les paroles ligne par ligne.

import { db, uid } from './db.js';
import { parseChord, chordPcs } from './theory.js';
import { renderFamilyHQ, renderFamily, SYNTH_RATE } from './synth.js';
import { encodeOpus, opusSupported } from './opus.js';
import { encodeWav } from './wav.js';
import { sortStems } from './songs.js';

export const ACC_STYLES = [
  ['pop', 'Pop'], ['rock', 'Rock'], ['ballad', 'Ballade'], ['folk', 'Folk'], ['shuffle', 'Shuffle / blues'],
  ['bossa', 'Bossa nova'], ['reggae', 'Reggae'], ['funk', 'Funk'], ['disco', 'Disco'], ['waltz', 'Valse (3 temps)'],
];
export const ACC_KEYS = [['piano', 'Piano', 0], ['guitar', 'Guitare folk', 25], ['epiano', 'Piano électrique', 4], ['organ', 'Orgue', 16]];

const K = 36, S = 38, H = 42, O = 46, R = 51, RIM = 37, CR = 49;
const H8 = [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5], SW = [0, 0.67, 1, 1.67, 2, 2.67, 3, 3.67];
// [temps dans la mesure, note GM, force]
const DRUMS = {
  pop: [[0, K, 0.9], [1, S, 0.8], [2, K, 0.85], [2.5, K, 0.6], [3, S, 0.8], ...H8.map((x) => [x, H, x % 1 ? 0.35 : 0.5])],
  rock: [[0, K, 1], [1, S, 0.95], [1.5, K, 0.7], [2, K, 0.9], [3, S, 0.95], ...H8.map((x) => [x, O, x % 1 ? 0.35 : 0.5])],
  ballad: [[0, K, 0.75], [2, RIM, 0.6], [2.5, K, 0.45], ...[0, 1, 2, 3].map((x) => [x, H, 0.35])],
  folk: [[0, K, 0.8], [1, RIM, 0.5], [2, K, 0.7], [3, RIM, 0.55], ...H8.map((x) => [x, H, 0.28])],
  shuffle: [[0, K, 0.9], [1, S, 0.85], [2, K, 0.85], [3, S, 0.85], ...SW.map((x) => [x, H, x % 1 ? 0.3 : 0.5])],
  bossa: [[0, K, 0.7], [1.5, K, 0.55], [2, K, 0.7], [3.5, K, 0.55], [0, RIM, 0.5], [0.75, RIM, 0.45], [1.5, RIM, 0.5], [2.5, RIM, 0.45], [3.25, RIM, 0.5], ...H8.map((x) => [x, H, 0.25])],
  reggae: [[2, K, 0.9], [2, RIM, 0.7], ...H8.map((x) => [x, H, x % 1 ? 0.45 : 0.25])],
  funk: [[0, K, 1], [0.75, K, 0.6], [1, S, 0.9], [2.5, K, 0.8], [3, S, 0.9], [3.75, S, 0.4], ...[...Array(16)].map((_, i) => [i / 4, H, i % 2 ? 0.25 : 0.45])],
  disco: [[0, K, 0.95], [1, K, 0.95], [2, K, 0.95], [3, K, 0.95], [1, S, 0.85], [3, S, 0.85], ...[0.5, 1.5, 2.5, 3.5].map((x) => [x, O, 0.45])],
  waltz: [[0, K, 0.85], [1, H, 0.4], [2, H, 0.4], [1, RIM, 0.35], [2, RIM, 0.35]],
};
// basse : [temps, degré (r = fondamentale, 5 = quinte, 8 = octave), durée en temps]
const BASS = {
  pop: [[0, 'r', 1.5], [1.5, 'r', 0.5], [2, '5', 1.5], [3.5, 'r', 0.5]],
  rock: H8.map((x) => [x, 'r', 0.45]),
  ballad: [[0, 'r', 2], [2, '5', 2]],
  folk: [[0, 'r', 1], [2, '5', 1]],
  shuffle: [[0, 'r', 0.6], [0.67, 'r', 0.3], [1, '3', 0.6], [1.67, '3', 0.3], [2, '5', 0.6], [2.67, '5', 0.3], [3, '6', 0.6], [3.67, '6', 0.3]],
  bossa: [[0, 'r', 1.4], [1.5, '5', 0.5], [2, '5', 1.4], [3.5, 'r', 0.5]],
  reggae: [[0.5, 'r', 0.4], [1, 'r', 0.9], [2.5, '5', 0.4], [3, 'r', 0.9]],
  funk: [[0, 'r', 0.4], [0.75, '8', 0.2], [1.5, 'r', 0.25], [2, '5', 0.4], [2.5, 'r', 0.25], [3.25, '8', 0.2], [3.5, 'r', 0.4]],
  disco: H8.map((x) => [x, x % 1 ? '8' : 'r', 0.4]),
  waltz: [[0, 'r', 1], [1, null], [2, null]],
};
// accords : [temps, durée en temps, force]
const KEYS = {
  pop: [[0, 1.5, 0.55], [1.5, 0.5, 0.45], [2, 1.5, 0.5], [3.5, 0.5, 0.45]],
  rock: H8.map((x) => [x, 0.45, x % 1 ? 0.4 : 0.55]),
  ballad: [[0, 4, 0.5]],
  folk: [[0, 1, 0.5], [1, 0.5, 0.4], [1.5, 1, 0.42], [2.5, 0.5, 0.42], [3, 0.5, 0.45], [3.5, 0.5, 0.4]],
  shuffle: [[0, 0.6, 0.5], [1.67, 0.3, 0.4], [2, 0.6, 0.5], [3.67, 0.3, 0.4]],
  bossa: [[0, 0.5, 0.45], [1, 0.5, 0.4], [1.5, 0.5, 0.45], [2.5, 0.5, 0.45], [3.5, 0.5, 0.4]],
  reggae: [[0.5, 0.25, 0.5], [1.5, 0.25, 0.5], [2.5, 0.25, 0.5], [3.5, 0.25, 0.5]],
  funk: [[0.5, 0.2, 0.5], [1.25, 0.2, 0.45], [2.75, 0.2, 0.5], [3.5, 0.2, 0.45]],
  disco: [[0.5, 0.3, 0.5], [1.5, 0.3, 0.5], [2.5, 0.3, 0.5], [3.5, 0.3, 0.5]],
  waltz: [[1, 0.8, 0.45], [2, 0.8, 0.42]],
};
const IV = { r: 0, 3: 4, 5: 7, 6: 9, 8: 12 };

export const styleBeats = (style) => (style === 'waltz' ? 3 : 4);

/** Morceau sans minutage : chaque accord prend `beatsPerChord` temps ; les lignes reçoivent leur temps. */
export function timeGrid(song, { bpm = 90, beatsPerChord = 4, bpb = 4 } = {}) {
  const beat = 60 / bpm, bar = beat * bpb;
  let t = bar; // une mesure d'introduction (décompte)
  const lines = song.doc?.lines || [];
  let lastLyric = null;
  for (const l of lines) {
    if (l.type === 'lyric') {
      if (lastLyric) lastLyric.e = t;
      l.s = t;
      const cs = [...(l.chords || [])].sort((a, b) => a.pos - b.pos);
      if (cs.length) for (const c of cs) { c.t = t; t += beat * beatsPerChord; }
      else t += bar;
      lastLyric = l;
      if (l.words) delete l.words;
    } else if (l.type === 'chords') {
      if (lastLyric) { lastLyric.e = t; lastLyric = null; }
      for (const c of l.chords || []) { c.t = t; t += beat * beatsPerChord; }
    }
  }
  if (lastLyric) lastLyric.e = t;
  const dur = t + bar;
  song.bpm = bpm;
  song.beats = []; song.downbeats = [];
  for (let k = 0, x = 0; x < dur; k++, x = k * beat) { song.beats.push(+x.toFixed(3)); if (k % bpb === 0) song.downbeats.push(+x.toFixed(3)); }
  song.clock = { ...(song.clock || {}), bpb, start: 0 };
  song.duration = dur;
  song.accompTimed = true;
  return dur;
}

/** Notes de l'accompagnement. chords : [{ name, s, e }] (temps audio) ; bars : débuts de mesure. */
export function accompNotes({ chords, bars, bpb = 4, style = 'pop', duration, keysProgram = 0 }) {
  const dr = DRUMS[style] || DRUMS.pop, bs = BASS[style] || BASS.pop, ks = KEYS[style] || KEYS.pop;
  const out = { drums: [], bass: [], keys: [] };
  const at = (t) => { for (let i = chords.length - 1; i >= 0; i--) if (chords[i].s <= t + 0.02) return chords[i].e > t ? chords[i] : null; return null; };
  const first = chords[0]?.s ?? 0, last = chords[chords.length - 1]?.e ?? duration;
  bars.forEach((a, bi) => {
    const b = bars[bi + 1] ?? a + (a - (bars[bi - 1] ?? a - 2));
    if (b <= first - 0.05 || a >= last) return;
    const beat = (b - a) / bpb;
    const T = (x) => a + x * beat;
    const scale = bpb / styleBeats(style); // 3 temps joués en 4 (ou l'inverse) : on étire
    // batterie (cymbale au début et toutes les 8 mesures)
    for (const [x, p, v] of dr) { const t = T(x * scale); if (t >= first - 0.05 && t < last) out.drums.push({ t, d: 0.2, pitch: p, vel: v }); }
    if (bi === bars.findIndex((x) => x >= first - 0.05) || bi % 8 === 0) out.drums.push({ t: a, d: 0.5, pitch: CR, vel: 0.55 });
    // basse
    for (const [x, deg, dd] of bs) {
      if (!deg) continue;
      const t = T(x * scale), c = at(t);
      const ch = c && parseChord(c.name);
      if (!ch) continue;
      const root = ch.bass ?? ch.root;
      let iv = IV[deg] ?? 0;
      if (deg === '3' && ch.intervals.includes(3)) iv = 3;
      let p = 28 + ((root - 4 + 12) % 12) + iv; // Mi1 … Ré#2
      if (p > 47) p -= 12;
      out.bass.push({ t, d: Math.max(0.1, dd * scale * beat * 0.95), pitch: p, vel: x === 0 ? 0.8 : 0.65, program: 33 });
    }
    // accords
    for (const [x, dd, v] of ks) {
      const t = T(x * scale), c = at(t);
      const ch = c && parseChord(c.name);
      if (!ch) continue;
      const pcs = chordPcs(ch);
      const notes = pcs.map((pc) => { let m = 52 + ((pc - 4 + 12) % 12); if (m > 66) m -= 12; return m; }).sort((q, w) => q - w);
      const strum = keysProgram >= 24 && keysProgram < 32 ? 0.012 : 0;
      notes.forEach((m, i) => out.keys.push({ t: t + i * strum, d: Math.max(0.1, dd * scale * beat * 0.92), pitch: m, vel: v, program: keysProgram }));
    }
  });
  return out;
}

async function render(notes, family, duration) {
  if (!notes.length) return null;
  const hq = await renderFamilyHQ(notes, family, duration).catch(() => null);
  if (hq) return hq;
  const mono = await renderFamily(notes, family === 'keys' ? 'piano' : family, duration);
  return { channels: [mono], rate: SYNTH_RATE };
}

async function toBlob({ channels, rate }) {
  if (opusSupported()) return encodeOpus(channels, rate, { bitrate: 128000 });
  const b = encodeWav(channels, rate, 16);
  return b instanceof Blob ? b : new Blob([b], { type: 'audio/wav' });
}

/**
 * Fabrique les pistes et les ajoute au morceau (remplace l'accompagnement précédent).
 * opts : { style, drums, bass, keys, keysProgram, chords, bars, bpb, duration, onStep }
 */
export async function addAccompaniment(song, opts) {
  const { style, chords, bars, bpb, duration, onStep = () => {} } = opts;
  const notes = accompNotes({ chords, bars, bpb, style, duration, keysProgram: opts.keysProgram ?? 0 });
  const want = [['drums', opts.drums, 'Batterie (auto)', 'drums'], ['bass', opts.bass, 'Basse (auto)', 'bass'], ['keys', opts.keys, 'Accords (auto)', opts.keysProgram >= 24 && opts.keysProgram < 32 ? 'guitar' : 'piano']];
  const made = [];
  for (const [fam, on, label, kind] of want) {
    if (!on || !notes[fam].length) continue;
    onStep(label);
    const r = await render(notes[fam], fam, duration);
    if (!r) continue;
    const blob = await toBlob(r);
    made.push({ label, kind, blob });
  }
  if (!made.length) throw new Error('rien à jouer (pas d’accords reconnus)');
  // on retire l'accompagnement précédent
  for (const st of song.stems.filter((x) => x.auto && x.auto.fam !== 'chords')) { if (st.blobId) await db.deleteBlob(st.blobId).catch(() => {}); delete song.mix[st.id]; }
  song.stems = song.stems.filter((x) => !x.auto || x.auto.fam === 'chords');
  for (const m of made) {
    const blobId = await db.putBlob(m.blob);
    const id = uid();
    song.stems.push({ id, kind: m.kind, label: m.label, blobId, name: `${m.label.replace(/[^\w]+/g, '-').toLowerCase()}.${m.blob.type.includes('ogg') ? 'ogg' : 'wav'}`, mime: m.blob.type, size: m.blob.size, auto: { style, at: Date.now() } });
    song.mix[id] = { vol: m.kind === 'drums' ? 0.85 : 0.9, mute: false, solo: false, pan: 0 };
  }
  song.stems = sortStems(song.stems);
  song.accomp = { style, drums: !!opts.drums, bass: !!opts.bass, keys: !!opts.keys, keysProgram: opts.keysProgram ?? 0 };
  await db.putSong(song);
  return made.length;
}

// ───────────────────────── accords en son (piste « Accords (son) ») ──
const CHORD_PROG = { piano: 0, guitar: 25, ukulele: 24 };

/**
 * Notes des accords du morceau, calées sur leur minutage : l'accord est plaqué à chaque changement,
 * puis rejoué à chaque mesure tant qu'il dure (sinon toutes les ~2,5 s).
 * chords : [{ name, s, e }] (temps audio), bars : débuts de mesure (facultatif).
 */
// Styles des accords joués. Évènements : [temps dans la mesure (en temps), type, force, durée en temps ('r' = résonne)].
// Types : A = tout l'accord (basse comprise), C = l'accord sans la basse, U = gratté vers le haut (aigus),
// S = accord très court (contretemps), B = basse, F = basse alternée (quinte), 0…9 = note n° de l'accord (arpège).
const ARP8 = (seq, d = 'r') => seq.map((k, i) => [i / 2, k, i ? 0.8 : 1, d]);
export const CHORD_STYLES = [
  { id: 'block', group: 'Plaqués', label: 'Plaqués', ev: [[0, 'A', 1, 'r']] },
  { id: 'arp-up', group: 'Arpèges', label: 'Montant', ev: ARP8([0, 1, 2, 3, 4, 5, 6, 7]) },
  { id: 'arp-updown', group: 'Arpèges', label: 'Monte et descend', ev: ARP8([0, 1, 2, 3, 4, 3, 2, 1]) },
  { id: 'arp-pick', group: 'Arpèges', label: 'Picking folk', ev: [[0, 'B', 1, 2], [0.5, 3, 0.7, 'r'], [1, 'F', 0.85, 2], [1.5, 2, 0.7, 'r'], [2, 'B', 0.9, 2], [2.5, 4, 0.7, 'r'], [3, 'F', 0.85, 1], [3.5, 2, 0.65, 'r']] },
  { id: 'arp-slow', group: 'Arpèges', label: 'Lent (noires)', ev: [[0, 0, 1, 'r'], [1, 2, 0.8, 'r'], [2, 3, 0.8, 'r'], [3, 4, 0.75, 'r']] },
  { id: 'arp-16', group: 'Arpèges', label: 'Rapide', ev: [0, 1, 2, 3, 4, 3, 2, 1, 0, 1, 2, 3, 4, 3, 2, 1].map((k, i) => [i / 4, k, i % 4 ? 0.65 : 0.9, 0.6]) },
  { id: 'r-pop', group: 'Rythmiques', label: 'Pop', ev: [[0, 'A', 1], [1, 'C', 0.8], [1.5, 'U', 0.55], [2.5, 'U', 0.55], [3, 'C', 0.8], [3.5, 'U', 0.5]],
    piano: [[0, 'B', 1, 2], [0, 'C', 1], [1.5, 'C', 0.75, 0.45], [2, 'B', 0.9, 2], [2, 'C', 0.9], [3, 'C', 0.75, 0.45]] },
  { id: 'r-ballad', group: 'Rythmiques', label: 'Ballade', ev: [[0, 'A', 1], [2, 'C', 0.8], [2.5, 'U', 0.5], [3.5, 'U', 0.5]],
    piano: [[0, 'B', 1, 'r'], [0, 'C', 0.9, 2], [2, 'C', 0.75, 2]] },
  { id: 'r-folk', group: 'Rythmiques', label: 'Folk (basse alternée)', ev: [[0, 'B', 1, 1], [1, 'C', 0.8], [2, 'F', 0.9, 1], [3, 'C', 0.8], [3.5, 'U', 0.5]] },
  { id: 'r-rock', group: 'Rythmiques', label: 'Rock (croches)', ev: [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5].map((x) => [x, 'A', x % 1 ? 0.6 : 0.85, 0.42]),
    piano: [[0, 'B', 1, 2], [2, 'B', 0.9, 2], ...[0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5].map((x) => [x, 'C', x % 1 ? 0.55 : 0.8, 0.42])] },
  { id: 'r-reggae', group: 'Rythmiques', label: 'Reggae (contretemps)', ev: [[1, 'S', 0.85], [3, 'S', 0.85]], piano: [[0, 'B', 0.9, 1.5], [1, 'S', 0.85], [3, 'S', 0.85]] },
  { id: 'r-bossa', group: 'Rythmiques', label: 'Bossa', ev: [[0, 'B', 0.9, 1.5], [0, 'C', 0.75, 1], [1.5, 'C', 0.65, 1], [2, 'F', 0.85, 1.5], [3, 'C', 0.7, 0.9]] },
];

export function chordHitNotes({ chords, bars = [], instrument = 'piano', style = 'block' }) {
  const prog = CHORD_PROG[instrument] ?? 0, piano = instrument === 'piano';
  const def = CHORD_STYLES.find((x) => x.id === style) || CHORD_STYLES[0];
  const ev = (piano && def.piano) || def.ev;
  const diffs = bars.slice(1).map((b, i) => b - bars[i]).filter((d) => d > 0.4 && d < 8).sort((x, y) => x - y);
  const barLen = diffs.length ? diffs[diffs.length >> 1] : 2.4, beat = barLen / 4;
  const kind = (ty) => (ty === 'B' || ty === 'F' ? 'b' : typeof ty === 'number' ? 'a' : 's');
  const out = [];
  const push = (t, d, m, vel) => out.push({ t, d: Math.max(0.06, d), pitch: m, vel, program: prog });
  for (const c of chords) {
    const ch = parseChord(c.name);
    if (!ch || !(c.e > c.s)) continue;
    const pcs = chordPcs(ch);
    const upper = pcs.map((pc) => { let m = 55 + ((pc - 7 + 12) % 12); if (m > 66) m -= 12; return m; }).sort((x, y) => x - y);
    const root = ch.bass ?? ch.root;
    const low = (piano ? 36 : 40) + ((root - (piano ? 0 : 4) + 12) % 12);
    const fifth = low + 7 > (piano ? 50 : 54) ? low - 5 : low + 7;
    const uk = instrument === 'ukulele';
    const all = uk ? upper : [low, ...upper.filter((m) => m !== low)];
    const top = upper.slice(-3);
    const nth = (k) => (k === 0 ? all[0] : all[1 + ((k - 1) % Math.max(1, all.length - 1))] ?? all[0]);
    // la mesure rejoue le motif : au changement d'accord, puis à chaque début de mesure
    const hits = [c.s];
    if (bars.length > 1) hits.push(...bars.filter((b) => b > c.s + 0.25 && b < c.e - 0.25));
    else for (let t = c.s + barLen; t < c.e - 0.4; t += barLen) hits.push(t);
    hits.forEach((t, k) => {
      const end = hits[k + 1] ?? c.e;
      const v0 = k ? 0.52 : 0.62;
      for (let i = 0; i < ev.length; i++) {
        const [x, ty, v = 1, dd] = ev[i];
        const at = t + x * beat;
        if (at >= end - 0.04) continue;
        // durée : donnée, « résonne » jusqu'à la fin, ou jusqu'au prochain coup du même genre
        let d;
        if (dd === 'r') d = end - at - 0.02;
        else if (dd != null) d = dd * beat;
        else { const nx = ev.find((e2, j) => j > i && e2[0] > x && kind(e2[1]) === kind(ty)); d = (nx ? nx[0] - x : 4 - x) * beat - 0.02; }
        d = Math.min(d, end - at - 0.01);
        const vel = v0 * v;
        if (ty === 'A' || ty === 'C') (ty === 'A' ? all : upper).forEach((m, j) => push(at + (piano ? 0 : j * 0.012), d, m, vel));
        else if (ty === 'U') [...top].reverse().forEach((m, j) => push(at + (piano ? 0 : j * 0.009), d, m, vel * 0.9));
        else if (ty === 'S') upper.forEach((m) => push(at, Math.min(d, beat * 0.28), m, vel));
        else if (ty === 'B') { if (!uk) push(at, d, low, vel); }
        else if (ty === 'F') { if (!uk) push(at, d, fifth, vel); }
        else push(at, d, nth(ty), vel);
      }
    });
  }
  return out;
}

/** Ajoute (ou refait) la piste « Accords (son) » ; les autres pistes ne bougent pas. */
export async function addChordTrack(song, { chords, bars, duration, instrument = 'piano', style = 'block' }) {
  const notes = chordHitNotes({ chords, bars, instrument, style });
  if (!notes.length) throw new Error('rien à jouer (pas d’accords reconnus)');
  const r = await render(notes, 'keys', duration);
  if (!r) throw new Error('son des accords indisponible');
  const blob = await toBlob(r);
  const old = song.stems.filter((x) => x.auto?.fam === 'chords');
  const keep = old[0] && song.mix[old[0].id] ? { ...song.mix[old[0].id] } : null;
  for (const st of old) { if (st.blobId) await db.deleteBlob(st.blobId).catch(() => {}); delete song.mix[st.id]; }
  song.stems = song.stems.filter((x) => x.auto?.fam !== 'chords');
  const blobId = await db.putBlob(blob), id = uid();
  const label = 'Accords (son)';
  song.stems.push({ id, kind: instrument === 'piano' ? 'piano' : 'guitar', label, blobId, name: `accords-son.${blob.type.includes('ogg') ? 'ogg' : 'wav'}`, mime: blob.type, size: blob.size, auto: { fam: 'chords', instrument, style, at: Date.now() } });
  song.mix[id] = keep || { vol: 0.8, mute: false, solo: false, pan: 0 };
  song.stems = sortStems(song.stems);
  await db.putSong(song);
  return id;
}
