// MusiMix — tablatures : fichiers MIDI et tablatures en texte (guitare, basse, batterie) convertis en alphaTex,
// la notation lue par alphaTab, pour être affichés et joués comme un fichier Guitar Pro.
// Unité de temps : 1/24 de noire (double-croche = 6, triple = 3, croche de triolet = 8).

import { parseAsciiTab, tokens } from './asciitab.js';

const Q = 24;
const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLATS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
const pitchName = (p, flat = false) => (flat === true ? FLATS : NAMES)[p % 12] + (Math.floor(p / 12) - 1);
// guillemets et caractères invisibles (MuseScore en laisse dans les noms) : ils rendraient le texte illisible
const q = (s) => `"${String(s || '').replace(/["\\\u0000-\u001f\u007f]/g, ' ').trim()}"`;
const KEYS = ['Cb', 'Gb', 'Db', 'Ab', 'Eb', 'Bb', 'F', 'C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#']; // de 7 bémols à 7 dièses

// batterie : note General MIDI → nom alphaTex
const DRUM = {
  35: 'Kick (hit)', 36: 'Kick (hit)', 37: 'Snare (side stick)', 38: 'Snare (hit)', 40: 'Snare (hit)', 39: 'Snare (hit)',
  41: 'Low Floor Tom (hit)', 43: 'Very Low Tom (hit)', 45: 'Low Tom (hit)', 47: 'Mid Tom (hit)', 48: 'High Tom (hit)', 50: 'High Floor Tom (hit)',
  42: 'Hi-Hat (closed)', 44: 'Hi-Hat (closed)', 46: 'Hi-Hat (open)', 49: 'Crash high (hit)', 52: 'Crash high (hit)', 55: 'Crash high (hit)', 57: 'Crash medium (hit)',
  51: 'Ride (middle)', 53: 'Ride (middle)', 59: 'Ride (middle)',
};

// ─────────────────────────────────────────────────────────── écriture ──

const STRAIGHT = [[96, '1'], [72, '2{d}'], [48, '2'], [36, '4{d}'], [24, '4'], [18, '8{d}'], [12, '8'], [9, '16{d}'], [6, '16'], [3, '32']];
const TRIPLET = { 8: '8{tu 3}', 16: '4{tu 3}' };

/** Durée [début, début + n[ découpée en valeurs de notes lisibles (on ne chevauche pas les temps pour rien). */
export function splitDur(p, n) {
  const out = [];
  while (n > 0) {
    const o = p % Q, room = o ? Q - o : n;
    let len = Math.min(n, room), txt = null;
    const inBeat = len < Q;
    if (inBeat && len % 3 !== 0 && TRIPLET[len]) txt = TRIPLET[len];
    else {
      const c = STRAIGHT.find(([v]) => v <= len && (v < Q || o === 0) && !(v === 96 && p % 96) && !(v === 48 && p % 48 && n < 72));
      if (c) { len = c[0]; txt = c[1]; } else { p += len; n -= len; continue; } // reste infime : ignoré
    }
    out.push({ len, txt }); p += len; n -= len;
  }
  return out;
}

/** « 4{d} » + effets de temps. */
const dur = (txt) => { const m = /^(\d+)(?:\{(.*)\})?$/.exec(txt); return `.${m[1]}${m[2] ? `{${m[2]}}` : ''}`; };

/**
 * tracks : [{ name, program, tuning (aiguë → grave) | null, perc, bars: [[{ p, end?, notes: ['3.2', …], fx?: ['h'] }]], low (main gauche : autres bars), clef }]
 * meta : { title, artist, tempo, ts: [num, den], key (dièses > 0, bémols < 0), tempos: { mesure: bpm }, sections: { mesure: titre } }
 */
export function writeTex(meta, tracks) {
  const [num, den] = meta.ts || [4, 4], barLen = (num * 4 * Q) / den;
  let s = `${meta.title ? `\\title ${q(meta.title)} ` : ''}${meta.artist ? `\\artist ${q(meta.artist)} ` : ''}\\tempo ${Math.round(meta.tempo || 120)}\n.\n`;
  const N = Math.max(1, ...tracks.flatMap((t) => [t.bars.length, t.low?.length || 0]));
  tracks.forEach((t, ti) => {
    s += `\\track ${q(t.name || `Piste ${ti + 1}`)}\n`;
    if (t.perc) s += '\\instrument percussion \\articulation defaults\n';
    else s += `${t.tuning ? `\\staff{score tabs} \\tuning ${t.tuning.map((x) => pitchName(x)).join(' ')}` : '\\staff{score}'} \\instrument ${t.program || 0}\n`;
    for (const [si, bars] of [t.bars, ...(t.low ? [t.low] : [])].entries()) {
    if (si) s += '\\staff{score}\n';
    for (let b = 0; b < N; b++) {
      const evs = (bars[b] || []).filter((e) => e.p < barLen).sort((x, y) => x.p - y.p);
      let line = b === 0 && !si ? `\\ts ${num} ${den} ` : '';
      if (b === 0 && meta.key && !t.perc) line += `\\ks ${KEYS[meta.key + 7]} `;
      if (b === 0 && (si || t.clef === 'bass')) line += '\\clef bass ';
      if (!ti && !si && meta.tempos?.[b]) line += `\\tempo ${Math.round(meta.tempos[b])} `;
      if (!ti && !si && meta.sections?.[b]) line += `\\section ${q(meta.sections[b])} `;
      let p = 0;
      const rest = (to) => { for (const d of splitDur(p, to - p)) line += `r${dur(d.txt)} `; p = to; };
      if (!evs.length) rest(barLen);
      else {
        evs.forEach((e, i) => {
          if (e.p > p) rest(e.p);
          const next = evs[i + 1]?.p ?? barLen, stop = Math.min(next, Math.max(e.p + 3, e.end ?? next));
          const parts = splitDur(e.p, stop - e.p);
          (t.perc ? parts.slice(0, 1) : parts).forEach((d, k, all) => {
            const fx = [...(k ? ['t'] : []), ...(k === all.length - 1 ? e.fx || [] : [])];
            // effet propre à une note (« 5.1{h} ») : sur la dernière valeur, avec la liaison éventuelle
            const ns = e.notes.map((x) => { const m = /^([^{"]+)\{(.*)\}$/.exec(x), f = [...fx, ...(m && k === all.length - 1 ? [m[2]] : [])]; return (m ? m[1] : x) + (f.length ? `{${f.join(' ')}}` : ''); });
            line += `${ns.length > 1 ? `(${ns.join(' ')})` : ns[0]}${dur(d.txt)} `;
            p += d.len;
          });
        });
        if (p < barLen) rest(barLen);
      }
      s += `${line}${b < N - 1 ? '|' : ''}\n`;
    }
    }
  });
  return s;
}

// ─────────────────────────────────────────────────────────── MIDI ──

const GTR = [64, 59, 55, 50, 45, 40], BASS = [43, 38, 33, 28];

function tuningFor(program, lo, hi) {
  if (program >= 32 && program <= 39) return lo >= 28 ? BASS : lo >= 26 ? [43, 38, 33, 26] : lo >= 23 ? [...BASS, 23] : null;
  if ((program >= 24 && program <= 31) || (program >= 104 && program <= 107)) {
    if (hi > 88) return null;
    return lo >= 40 ? GTR : lo >= 38 ? [64, 59, 55, 50, 45, 38] : lo >= 35 ? [...GTR, 35] : null;
  }
  return null;
}

/** Place un accord sur le manche au plus près de la main. Retourne [[corde, frette]…] ou null. */
export function fretChord(pitches, tuning, hand) {
  const ps = [...new Set(pitches)].sort((a, b) => b - a).slice(0, tuning.length);
  let best = null;
  const walk = (i, used, acc) => {
    if (i === ps.length) {
      const f = acc.map((x) => x[1]).filter((x) => x > 0);
      const span = f.length ? Math.max(...f) - Math.min(...f) : 0;
      const pos = f.length ? Math.min(...f) : hand;
      const cost = (span > 4 ? (span - 4) * 12 : span * 0.5) + Math.abs(pos - hand) + (Math.max(0, ...f) > 12 ? 2 : 0) + (f.length ? pos * 0.15 : 0);
      if (!best || cost < best.cost) best = { cost, acc: acc.slice(), pos };
      return;
    }
    for (let s = 0; s < tuning.length; s++) {
      const f = ps[i] - tuning[s];
      if (f < 0 || f > 24 || used & (1 << s) || (acc.length && s < acc[acc.length - 1][0])) continue;
      acc.push([s, f]); walk(i + 1, used | (1 << s), acc); acc.pop();
    }
  };
  walk(0, 0, []);
  return best;
}

/** Fichier MIDI lu par parseMidi → alphaTex (rythme arrondi à la double-croche ou au triolet, temps par temps). */
export function midiToTex(mid, { title = '', artist = '' } = {}) {
  const [num, den] = mid.timeSig, beats = mid.beats, U = (Q * 4) / den, barLen = num * U;
  if (!mid.tracks.length || beats.length < 2) throw new Error('Ce fichier MIDI ne contient pas de notes.');
  const pos = (t) => { // secondes → unités
    let lo = 0, hi = beats.length - 1;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (beats[m] <= t + 1e-6) lo = m; else hi = m; }
    return (lo + (t - beats[lo]) / Math.max(1e-3, beats[lo + 1 < beats.length ? lo + 1 : lo] - beats[lo] || 0.5)) * U;
  };
  let nb = 0;
  let tracks = mid.tracks.map((tr, ti) => {
    const perc = tr.channels.includes(9), program = tr.notes[0]?.program ?? 0;
    // chaque temps choisit sa grille : doubles-croches ou triolets
    const raw = tr.notes.map((n) => ({ u: pos(n.t), e: pos(n.t + n.d), n }));
    const cell = {}, base = (u) => { const m = Math.floor((u + 2) / barLen) * barLen; return m + Math.floor((u + 2 - m) / Q) * Q; }; // début du temps, compté depuis la mesure
    for (const r of raw) {
      const c = base(r.u), o = r.u - c, k = (cell[c] ||= [0, c % barLen + Q > barLen ? 1e9 : 0]); // temps incomplet (7/8…) : pas de triolet
      k[0] += Math.abs(o - Math.round(o / 6) * 6); k[1] += Math.abs(o - Math.round(o / 8) * 8);
    }
    const on = new Map();
    for (const r of raw) {
      const c = base(r.u), g = cell[c][1] + 0.5 < cell[c][0] ? 8 : 6;
      const u = Math.max(0, c + Math.round((r.u - c) / g) * g);
      const e = on.get(u) || on.set(u, { u, end: 0, ps: [] }).get(u);
      e.ps.push(r.n.pitch); e.end = Math.max(e.end, r.e);
    }
    const list = [...on.values()].sort((a, b) => a.u - b.u);
    const all = tr.notes.map((n) => n.pitch), tuning = perc ? null : tuningFor(program, Math.min(...all), Math.max(...all));
    const bars = [];
    let hand = 2;
    for (const e of list) {
      const b = Math.floor(e.u / barLen), p = e.u - b * barLen;
      let notes;
      if (perc) notes = [...new Set(e.ps.map((x) => DRUM[x]).filter(Boolean))].map(q);
      else if (tuning) {
        const f = fretChord(e.ps, tuning, hand);
        if (f) { hand = f.pos; notes = f.acc.map(([s, fr]) => `${fr}.${s + 1}`); }
        else { const one = fretChord([Math.max(...e.ps)], tuning, hand); notes = one ? one.acc.map(([s, fr]) => `${fr}.${s + 1}`) : []; }
      } else notes = [...new Set(e.ps)].filter((x) => x >= 12).sort((x, y) => x - y).map((x) => pitchName(x, mid.keySig < 0));
      if (!notes.length) continue;
      // un vrai silence (au moins un temps) est écrit ; les petits blancs entre deux notes ne le sont pas
      (bars[b] ||= []).push({ p, end: Math.max(Math.floor(p / Q) * Q + Q, Math.ceil((e.end - b * barLen) / Q - 0.15) * Q), notes });
    }
    for (let b = 0; b < bars.length; b++) bars[b] ||= [];
    nb = Math.max(nb, bars.length);
    const mean = all.reduce((a, x) => a + x, 0) / all.length;
    return { name: tr.name || (perc ? 'Batterie' : `Piste ${ti + 1}`), program, tuning, perc, bars, mean, clef: !perc && !tuning && mean < 55 ? 'bass' : null };
  }).filter((t) => t.bars.some((b) => b.length));
  // piano écrit sur deux pistes (une par main) : réunies sur deux portées, comme une vraie partition de piano
  const plain = (n) => n.toLowerCase().replace(/\b(right|left|rh|lh|md|mg|main|hand|droite|gauche|treble|bass|upper|lower|\d)\b|[^a-zà-ÿ]/g, '');
  for (let i = 0; i + 1 < tracks.length; i++) {
    const a = tracks[i], b = tracks[i + 1];
    if (a.perc || b.perc || a.program > 7 || a.program !== b.program || plain(a.name) !== plain(b.name) || Math.abs(a.mean - b.mean) < 5) continue;
    const [hi, lo] = a.mean > b.mean ? [a, b] : [b, a];
    tracks.splice(i, 2, { ...hi, name: a.name, low: lo.bars, clef: null });
  }
  if (!tracks.length) throw new Error('Ce fichier MIDI ne contient pas de notes.');
  const db = mid.downbeats, quarters = (num * 4) / den, tempos = {};
  const bpmAt = (b) => (db[b + 1] != null ? (quarters * 60) / (db[b + 1] - db[b]) : null);
  const tempo = bpmAt(0) || mid.bpm || 120;
  let cur = tempo;
  for (let b = 1; b < nb; b++) { const v = bpmAt(b); if (v && Math.abs(v - cur) > 1.5) { tempos[b] = v; cur = v; } }
  return writeTex({ title, artist, tempo, ts: [num, den], key: mid.keySig || 0, tempos }, tracks);
}

// ─────────────────────────────────────────────────── tablatures en texte ──

const DR_LAB = [
  [/^(h\.?h|hi|hat|ho|hc|h)$/i, 42, 46], [/^(sd?|sn|sna|cc?l)$/i, 38], [/^(bd|b|kd?|bass|gc)$/i, 36], [/^(cc?\d?|cr|crash)$/i, 49], [/^(rd?|rc|ri|ride|rb)$/i, 51],
  [/^(t1|ht|tt?1)$/i, 48], [/^(t2|mt|t)$/i, 45], [/^(ft?\d?|t3|t4|lt)$/i, 43], [/^(hf|fh|pd)$/i, 42],
];
const DR_RE = /^\s*([A-Za-z]{1,5}\d?)\s*[|:]\s*([-xXoOdfgbB#@*.|\s\d]+?)\s*$/;

function drumLine(line) {
  const m = DR_RE.exec(line);
  if (!m || (m[2].match(/-/g) || []).length < 3 && !/[xo]/i.test(m[2])) return null;
  const l = DR_LAB.find(([re]) => re.test(m[1]));
  return l ? { gm: l[1], open: l[2], body: m[2].replace(/\s/g, '') } : null;
}

/** Tablature de batterie en texte (« HH|x-x-x-x-| »). */
export function parseDrumTab(text) {
  const lines = String(text || '').replace(/\r/g, '').split('\n'), systems = [];
  let label = null;
  for (let i = 0; i < lines.length; i++) {
    const a = drumLine(lines[i]);
    if (!a) { const t = lines[i].trim(); if (t && t.length <= 60 && !/https?:|[-=]{4}|\|/.test(t)) label = t; continue; }
    const g = [a];
    while (i + 1 < lines.length && drumLine(lines[i + 1])) g.push(drumLine(lines[++i]));
    if (g.length < 2 || !g.some((x) => x.gm === 38 || x.gm === 36)) continue;
    systems.push({ label, rows: g }); label = null;
  }
  return systems;
}

/** Colonnes de barres communes → [[début, fin]…] */
function cells(rows, isBar) {
  const W = Math.max(...rows.map((r) => r.length)), cut = [-1];
  for (let c = 0; c < W; c++) if (rows.every((r) => c >= r.length || isBar(r[c]))) cut.push(c);
  if (cut[cut.length - 1] !== W) cut.push(W);
  const out = [];
  for (let i = 0; i + 1 < cut.length; i++) if (cut[i + 1] - cut[i] > 2) out.push([cut[i] + 1, cut[i + 1]]);
  // pas de barres de mesure : une mesure toutes les 16 colonnes
  if (out.length === 1 && out[0][1] - out[0][0] > 40) { const [a, z] = out[0], r = []; for (let c = a; c < z; c += 16) r.push([c, Math.min(z, c + 16), 16]); return r; }
  return out;
}

/** Colonne → place dans une mesure à 4 temps : le texte n'écrit pas le rythme, on se fie à l'espacement. */
function placer(c0, c1, onsets, full) {
  let w = full || c1 - c0, lead = 0;
  if (!full && w % 4 === 1 && onsets.every((c) => c > c0)) { lead = 1; w--; } // « |-0--3-- » : tiret d'ouverture
  else if (!full && w % 4 === 1) w--;
  const st = w > 20 ? 3 : 6, max = 96 / st - 1, used = new Map();
  let last = -1;
  for (const c of [...new Set(onsets)].sort((a, b) => a - b)) { const s = Math.min(max, Math.max(last + 1, Math.round(((c - c0 - lead) / w) * (max + 1)))); used.set(c, s * st); last = s; }
  return (c) => used.get(c);
}

const OPEN = { 6: GTR, 4: BASS, 5: [43, 38, 33, 28, 23], 7: [...GTR, 35] };
function tuningOf(names) {
  const base = OPEN[names.length] || GTR;
  return names.map((n, i) => { // la note écrite, dans l'octave la plus proche de l'accordage standard
    const pc = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[n.toUpperCase()] ?? base[i] % 12;
    const d = ((pc - base[i]) % 12 + 18) % 12 - 6;
    return base[i] + d;
  });
}

/** Tablature en texte (guitare, basse ou batterie) → alphaTex, ou null si rien n'est reconnu. */
export function asciiToTex(text, { title = '', artist = '', tempo = null } = {}) {
  const tp = tempo || +(/(?:tempo|bpm)\s*[:=]?\s*(\d{2,3})|(\d{2,3})\s*bpm/i.exec(text)?.slice(1).find(Boolean) || 0) || 100;
  const sections = {};
  const drums = parseDrumTab(text), gtr = parseAsciiTab(text).systems.filter((s) => s.rows.some((r) => /\d/.test(r)));
  if (drums.length && drums.length >= gtr.length) {
    const bars = [];
    for (const s of drums) {
      if (s.label) sections[bars.length] = s.label;
      for (const [a, z, full] of cells(s.rows.map((r) => r.body), (ch) => ch === '|')) {
        const hits = [];
        for (const r of s.rows) for (let c = a; c < z; c++) if (/[xXoOdfgbB#@*]/.test(r.body[c] || '')) hits.push([c, r.open && /[oO]/.test(r.body[c]) ? r.open : r.gm]);
        const at = placer(a, z, hits.map((h) => h[0]), full), m = new Map();
        for (const [c, gm] of hits) (m.get(at(c)) || m.set(at(c), new Set()).get(at(c))).add(DRUM[gm]);
        bars.push([...m].map(([p, n]) => ({ p, notes: [...n].map(q) })));
      }
    }
    return writeTex({ title, artist, tempo: tp, sections }, [{ name: 'Batterie', perc: true, bars }]);
  }
  if (!gtr.length) return null;
  // une piste par nombre de cordes et accordage (guitare et basse dans le même texte)
  const n0 = gtr[0].rows.length, use = gtr.filter((s) => s.rows.length === n0), bars = [];
  for (const s of use) {
    if (s.label) sections[bars.length] = s.label.replace(/^\[|\]$/g, '');
    const part = [], tk = s.rows.map(tokens);
    for (const [a, z, full] of cells(s.rows, (ch) => ch === '|' || ch === ' ')) {
      const ns = [];
      tk.forEach((row, si) => row.forEach((t, i) => {
        if (t.k !== 'n' || t.c < a || t.c >= z || +t.t > 29) return;
        const nx = row[i + 1], fx = nx?.k === 'lig' && nx.c === t.c + t.w ? { h: 'h', p: 'h', b: 'b (0 4)' }[nx.t] : nx?.k === 'sl' && nx.c === t.c + t.w && row[i + 2]?.k === 'n' ? 'ss' : nx?.k === 'vib' ? 'v' : null;
        ns.push([t.c, `${t.dead ? 'x' : +t.t}.${si + 1}${fx ? `{${fx}}` : ''}`]);
      }));
      const at = placer(a, z, ns.map((x) => x[0]), full), m = new Map();
      for (const [c, x] of ns) (m.get(at(c)) || m.set(at(c), []).get(at(c))).push(x);
      part.push([...m].map(([p, notes]) => ({ p, notes })));
    }
    const rep = typeof s.repeat === 'number' ? Math.min(16, s.repeat) : 1;
    for (let k = 0; k < rep; k++) bars.push(...part.map((b) => b.map((e) => ({ ...e }))));
  }
  const bass = n0 === 4 || (n0 === 5 && /b/i.test(use[0].strings[4]));
  return writeTex({ title, artist, tempo: tp, sections }, [{ name: bass ? 'Basse' : 'Guitare', program: bass ? 33 : 25, tuning: tuningOf(use[0].strings), bars }]);
}
