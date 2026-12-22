// MusiMix — éditeur de tablatures : le modèle (aucun affichage ici).
// La partition est tenue comme de simples données (format JsonConverter d'alphaTab). Chaque modification copie
// seulement la mesure touchée : annuler / rétablir ne coûte presque rien. Règle d'or : une mesure modifiée est
// toujours juste (raccourcir ajoute un silence derrière, allonger prend la place de ce qui suit).

const Q = 960; // tics par noire (comme alphaTab)
export const DURS = [1, 2, 4, 8, 16, 32];
const EPS = 0.5;

/** Accordages proposés, de la corde la plus aiguë à la plus grave (notes MIDI). */
export const TUNINGS = {
  guitar: [['Standard (Mi La Ré Sol Si Mi)', [64, 59, 55, 50, 45, 40]], ['Drop D (Ré grave)', [64, 59, 55, 50, 45, 38]], ['Un demi-ton plus bas', [63, 58, 54, 49, 44, 39]], ['Un ton plus bas', [62, 57, 53, 48, 43, 38]],
    ['DADGAD', [62, 57, 55, 50, 45, 38]], ['Open G (Sol)', [62, 59, 55, 50, 43, 38]], ['Open D (Ré)', [62, 57, 54, 50, 45, 38]], ['7 cordes', [64, 59, 55, 50, 45, 40, 35]]],
  bass: [['Standard (Mi La Ré Sol)', [43, 38, 33, 28]], ['Drop D (Ré grave)', [43, 38, 33, 26]], ['Un demi-ton plus bas', [42, 37, 32, 27]], ['5 cordes (Si grave)', [43, 38, 33, 28, 23]], ['6 cordes', [48, 43, 38, 33, 28, 23]]],
  uke: [['Standard (Sol Do Mi La)', [69, 64, 60, 67]], ['Sol grave', [69, 64, 60, 55]], ['Baryton (Ré Sol Si Mi)', [64, 59, 55, 50]]],
};
export const familyOf = (tuning) => (tuning.length === 4 && tuning[0] >= 60 ? 'uke' : tuning[0] <= 50 ? 'bass' : 'guitar');

/** Pistes que l'on peut créer. */
export const KINDS = [
  { id: 'steel', name: 'Guitare folk', prog: 25, tun: 'guitar' }, { id: 'nylon', name: 'Guitare classique', prog: 24, tun: 'guitar' },
  { id: 'clean', name: 'Guitare électrique', prog: 27, tun: 'guitar' }, { id: 'dist', name: 'Guitare saturée', prog: 30, tun: 'guitar' },
  { id: 'bass', name: 'Basse', prog: 33, tun: 'bass' }, { id: 'uke', name: 'Ukulélé', prog: 24, tun: 'uke' }, { id: 'drums', name: 'Batterie', drums: true },
];

/** Éléments de batterie du pavé : [nom, numéro]. */
export const DRUMS = [['Grosse caisse', 36], ['Caisse claire', 38], ['Rimshot', 37], ['Charley fermé', 42], ['Charley ouvert', 46], ['Charley au pied', 44], ['Ride', 51], ['Cloche de ride', 53], ['Crash', 49], ['Crash 2', 57], ['Splash', 55], ['China', 52], ['Tom aigu', 48], ['Tom médium', 47], ['Tom grave', 45], ['Tom basse', 43]];

const NAMES = ['c', 'c#', 'd', 'd#', 'e', 'f', 'f#', 'g', 'g#', 'a', 'a#', 'b'];
const texNote = (m) => `${NAMES[m % 12]}${Math.floor(m / 12) - 1}`;

/** Partition vierge d'une piste (données), fabriquée par alphaTab pour avoir tous les champs attendus. */
export function blankScore(AT, kind, { title = '', artist = '', tempo = 120, num = 4, den = 4 } = {}) {
  const q = (s) => `"${String(s).replace(/["\\]/g, ' ')}"`, k = KINDS.find((x) => x.id === kind) || KINDS[0];
  const head = `\\title ${q(title)} \\artist ${q(artist)} \\tempo ${tempo} .\n\\track ${q(k.name)} `;
  const tex = k.drums
    // une mesure qui utilise chaque élément une fois : la piste garde ainsi la liste complète
    ? `${head}\\instrument percussion \\ts ${num} ${den} (${DRUMS.map((d) => d[1]).join(' ')}).4`
    : `${head}\\staff{score tabs} \\tuning ${TUNINGS[k.tun][0][1].map(texNote).join(' ')} \\instrument ${k.prog} ${k.tun === 'bass' ? '\\clef f4 ' : ''}\\ts ${num} ${den} r.1`;
  const d = toData(AT, AT.importer.ScoreLoader.loadAlphaTex(tex, new AT.Settings()));
  const T = d.tracks[0], B = T.staves[0].bars[0];
  B.voices = [{ id: 0, beats: [rest(1)] }]; T.shortname = short(k.name);
  if (k.drums) B.clef = 0; // clé de batterie
  return d;
}

/** Nom court, dans la marge de la partition. */
const short = (n) => { const w = n.trim().split(/\s+/); return n.length <= 8 ? n : w.length > 1 ? `${w[0][0]}. ${w.slice(1).join(' ')}`.slice(0, 9) : `${n.slice(0, 7)}.`; };

export const toData = (AT, score) => JSON.parse(AT.model.JsonConverter.scoreToJson(score));

const rest = (duration, dots = 0) => ({ notes: [], isempty: false, duration, dots, tupletnumerator: -1, tupletdenominator: -1, dynamics: 5, automations: [] });
const isRest = (b) => !b.notes?.length;
const inTuplet = (b) => b.tupletnumerator > 0 && b.tupletdenominator > 0;
const isGrace = (b) => !!b.gracetype;
const rawTicks = (dur, dots) => { const t = dur > 0 ? (4 * Q) / dur : -dur * 4 * Q; return dots === 1 ? t * 1.5 : dots === 2 ? t * 1.75 : t; };

/** Durée d'un temps en tics ; un silence de ronde seul dans la mesure vaut toute la mesure. */
function ticks(b, voice, cap) {
  if (isGrace(b)) return 0;
  if (voice.beats.length === 1 && isRest(b) && (b.duration === 1 || b.isempty)) return cap;
  let t = rawTicks(b.duration, b.dots || 0);
  if (inTuplet(b)) t = (t * b.tupletdenominator) / b.tupletnumerator;
  return t;
}

/** Remplit `n` tics de silences, posés sur les temps forts. */
function fill(pos, n) {
  const out = [];
  while (n > 14) {
    const step = [3840, 1920, 960, 480, 240, 120, 60, 30, 15].find((s) => s <= n + EPS && Math.abs(pos / s - Math.round(pos / s)) < 0.01) || [3840, 1920, 960, 480, 240, 120, 60, 30, 15].find((s) => s <= n + EPS);
    out.push(rest((4 * Q) / step)); pos += step; n -= step;
  }
  return out;
}

/** La plus longue durée écrivable qui tient dans `n` tics. */
function longest(n) {
  for (const d of [1, 2, 4, 8, 16, 32, 64]) for (const p of [1, 0]) if (rawTicks(d, p) <= n + EPS) return [d, p];
  return [64, 0];
}

/** Groupe (triolet…) auquel appartient le temps i : [premier, dernier]. */
function group(beats, i) {
  const same = (a, b) => inTuplet(a) && a.tupletnumerator === b.tupletnumerator && a.tupletdenominator === b.tupletdenominator;
  let a = i; while (a > 0 && same(beats[a - 1], beats[i])) a--;
  for (let s = a; s <= i;) {
    let sum = 0, e = s;
    for (; e < beats.length && same(beats[e], beats[i]); e++) {
      if (isGrace(beats[e])) continue;
      sum += (rawTicks(beats[e].duration, beats[e].dots || 0) * beats[e].tupletdenominator) / beats[e].tupletnumerator;
      const l = Math.log2(sum / 15); if (e > s && Math.abs(l - Math.round(l)) < 0.001) break;
    }
    e = Math.min(e, beats.length - 1); while (e > s && !same(beats[e], beats[i])) e--;
    if (i <= e) return [s, e];
    s = e + 1;
  }
  return [i, i];
}

export class EditError extends Error {}

export class TabDoc {
  constructor(data) {
    this.d = data; this.cur = { t: 0, b: 0, i: 0, s: 1 }; this.past = []; this.next = []; this.rev = 0;
    let id = 0;
    for (const t of data.tracks) for (const s of t.staves) for (const b of s.bars) { id = Math.max(id, b.id || 0); for (const v of b.voices) { id = Math.max(id, v.id || 0); for (const x of v.beats) { id = Math.max(id, x.id || 0); for (const n of x.notes || []) id = Math.max(id, n.id || 0); } } }
    this.id = id + 1;
  }

  // ───────────────────────── lecture
  track(t = this.cur.t) { return this.d.tracks[t]; }
  staff(t = this.cur.t) { return this.track(t).staves[0]; }
  bar(t = this.cur.t, b = this.cur.b) { return this.staff(t).bars[b]; }
  get count() { return this.d.masterbars.length; }
  isDrums(t = this.cur.t) { return !!this.staff(t).ispercussion; }
  tuning(t = this.cur.t) { return this.staff(t).stringtuning?.tunings || []; }
  canEdit(t = this.cur.t) { return this.isDrums(t) || this.tuning(t).length > 0; }
  beats(b = this.cur.b, t = this.cur.t) { return this.bar(t, b).voices[0].beats; }
  beat() { return this.beats()[this.cur.i]; }
  /** Note du curseur (corde s : 1 = la plus grave). */
  note(s = this.cur.s) { return this.isDrums() ? null : this.beat()?.notes?.find((n) => n.string === s) || null; }

  cap(b, t = this.cur.t) {
    const m = this.d.masterbars[b], full = (m.timesignaturenumerator * 4 * Q) / m.timesignaturedenominator;
    if (!m.isanacrusis) return full;
    const v = this.staff(t).bars[b].voices[0], s = v.beats.reduce((n, x) => n + ticks(x, { beats: [0, 0] }, full), 0);
    return s || full;
  }
  startOf(i = this.cur.i, b = this.cur.b, t = this.cur.t) { const v = this.bar(t, b).voices[0], c = this.cap(b, t); let p = 0; for (let k = 0; k < i; k++) p += ticks(v.beats[k], v, c); return p; }
  /** Temps présent à la fraction x (0 à 1) de la mesure : pour suivre la lecture. */
  beatAt(b, x, t = this.cur.t) {
    const v = this.bar(t, b)?.voices[0]; if (!v) return 0;
    const c = this.cap(b, t); let p = 0, r = 0;
    v.beats.forEach((q, k) => { if (p <= x * c + 1) r = k; p += ticks(q, v, c); });
    return r;
  }
  /** Mesures dont les temps ne font pas le compte (fichiers importés). */
  isOff(b, t = this.cur.t) { const v = this.bar(t, b).voices[0], c = this.cap(b, t); return Math.abs(v.beats.reduce((n, x) => n + ticks(x, v, c), 0) - c) > 2; }

  // ───────────────────────── modification
  /** Une modification annulable. fn peut lever EditError : rien ne change alors. */
  edit(fn) {
    const d = this.d, cur = { ...this.cur };
    this.d = { ...d, masterbars: [...d.masterbars], tracks: [...d.tracks] };
    let r;
    try { r = fn(); } catch (e) { this.d = d; this.cur = cur; throw e; }
    if (r === false) { this.d = d; this.cur = cur; return false; }
    this.past.push({ d, cur }); if (this.past.length > 300) this.past.shift();
    this.next = []; this.rev++; this.clamp(); return true;
  }
  undo() { return this.swap(this.past, this.next); }
  redo() { return this.swap(this.next, this.past); }
  swap(a, b) { const x = a.pop(); if (!x) return false; b.push({ d: this.d, cur: { ...this.cur } }); this.d = x.d; this.cur = { ...x.cur }; this.rev++; this.clamp(); return true; }
  clamp() {
    const c = this.cur;
    c.t = Math.max(0, Math.min(c.t, this.d.tracks.length - 1)); c.b = Math.max(0, Math.min(c.b, this.count - 1));
    c.i = Math.max(0, Math.min(c.i, this.beats().length - 1)); c.s = Math.max(1, Math.min(c.s, this.tuning().length || 1));
  }

  ownTrack(t) { const T = this.d.tracks[t] = { ...this.d.tracks[t] }; T.staves = T.staves.map((s) => ({ ...s, bars: [...s.bars] })); return T; }
  /** Mesure prête à être modifiée : copiée, et juste. */
  ownBar(t = this.cur.t, b = this.cur.b) {
    const S = this.ownTrack(t).staves[0], x = S.bars[b] = structuredClone(S.bars[b]), v = x.voices[0], c = this.cap(b, t);
    if (!v.beats.length) v.beats.push(rest(1));
    for (const q of v.beats) q.isempty = false;
    const sum = v.beats.reduce((n, q) => n + ticks(q, v, c), 0);
    if (sum < c - 2 && !this.d.masterbars[b].isanacrusis) v.beats.push(...fill(sum, c - sum));
    return x;
  }
  uid() { return this.id++; }

  /** Donne la durée voulue au temps i. max : ne prend pas plus que ces tics (sinon toute la fin de la mesure). */
  resize(v, i, cap, dur, dots, max = Infinity) {
    const B = v.beats, x = B[i];
    if (isGrace(x)) return;
    if (inTuplet(x)) {
      if (x.duration === dur && (x.dots || 0) === dots) return;
      throw new EditError('Cette note est dans un triolet : retire d’abord le triolet');
    }
    const have = ticks(x, v, cap), total = Math.max(cap, B.reduce((n, q) => n + ticks(q, v, cap), 0));
    let pos = 0; for (let k = 0; k < i; k++) pos += ticks(B[k], v, cap);
    const want = rawTicks(dur, dots);
    if (want > Math.min(max, total - pos) + EPS) throw new EditError('Pas la place : la mesure est trop courte pour cette durée ici');
    Object.assign(x, { duration: dur, dots });
    if (want < have - EPS) { B.splice(i + 1, 0, ...fill(pos + want, have - want)); return; }
    let need = want - have;
    while (need > EPS && B[i + 1]) {
      let e = i + 1; while (e < B.length - 1 && isGrace(B[e])) e++;
      const [, z] = inTuplet(B[e]) ? group(B, e) : [e, e];
      const got = B.slice(i + 1, z + 1).reduce((n, q) => n + ticks(q, v, cap), 0);
      const gone = B.splice(i + 1, z - i);
      // un changement d'instrument posé sur un temps avalé ne se perd pas
      for (const g of gone) if (g.automations?.length) x.automations = [...(x.automations || []), ...g.automations];
      if (got > need + EPS) B.splice(i + 1, 0, ...fill(pos + want, got - need));
      need -= got;
    }
  }

  /** Change la durée du temps du curseur. */
  setDuration(dur, dots = 0) {
    return this.edit(() => { const x = this.ownBar(), v = x.voices[0]; this.resize(v, this.cur.i, this.cap(this.cur.b), dur, dots); });
  }

  /** Un silence devient un temps à la durée d'écriture, s'il y a la place (sinon il garde la sienne). */
  shape(v, dur, dots) {
    const i = this.cur.i, x = v.beats[i], cap = this.cap(this.cur.b);
    if (!isRest(x) || inTuplet(x) || isGrace(x)) return;
    let room = 0; for (let k = i; k < v.beats.length && isRest(v.beats[k]) && !inTuplet(v.beats[k]); k++) room += ticks(v.beats[k], v, cap);
    if (rawTicks(dur, dots) > room + EPS) [dur, dots] = longest(Math.min(room, ticks(x, v, cap)));
    this.resize(v, i, cap, dur, dots, room);
  }

  /** Pose une case sur une corde (la même case une deuxième fois l'enlève). */
  putFret(s, fret, dur, dots = 0, toggle = true) {
    return this.edit(() => {
      const v = this.ownBar().voices[0], old = v.beats[this.cur.i].notes.find((n) => n.string === s);
      this.cur.s = s;
      const x = v.beats[this.cur.i];
      if (old && toggle && old.fret === fret && !old.istiedestination) { x.notes = x.notes.filter((n) => n !== old); return; }
      if (old) { Object.assign(old, { fret, istiedestination: false, isdead: false }); if (old.harmonictype === 1) old.harmonicvalue = fret; return; }
      this.shape(v, dur, dots);
      x.notes = [...x.notes, { id: this.uid(), string: s, fret, dynamics: x.dynamics ?? 5 }];
    });
  }

  /** Numéro d'élément d'une note de batterie. */
  drumOf(n, t = this.cur.t) { const A = this.track(t).percussionarticulations || [], a = A.length ? A[n.percussionarticulation] : null; return a ? a.outputmidinumber : n.percussionarticulation; }

  toggleDrum(num, dur, dots, articulations) {
    return this.edit(() => {
      const v = this.ownBar().voices[0], x = v.beats[this.cur.i], old = x.notes.find((n) => this.drumOf(n) === num);
      if (old) { x.notes = x.notes.filter((n) => n !== old); return; }
      this.shape(v, dur, dots);
      const T = this.track(); let A = T.percussionarticulations || [], k = num;
      if (A.length) {
        k = A.findIndex((a) => a.outputmidinumber === num);
        if (k < 0) { const a = articulations.find((q) => q.outputmidinumber === num); if (!a) throw new EditError('Élément inconnu'); k = A.length; T.percussionarticulations = A = [...A, a]; }
      }
      const used = new Set(x.notes.map((n) => n.string)); let s = 1; while (used.has(s)) s++;
      x.notes = [...x.notes, { id: this.uid(), string: s, percussionarticulation: k, dynamics: x.dynamics ?? 5 }];
    });
  }

  /** Efface la note du curseur, ou tout le temps. */
  erase(all = false) {
    const x = this.beat(), n = this.note();
    if (!x || isRest(x)) return false;
    return this.edit(() => { const q = this.ownBar().voices[0].beats[this.cur.i]; q.notes = all || !n || this.isDrums() ? [] : q.notes.filter((m) => m.string !== this.cur.s); });
  }

  toRest(dur, dots) {
    return this.edit(() => { const v = this.ownBar().voices[0], x = v.beats[this.cur.i]; if (isRest(x)) this.shape(v, dur, dots); else x.notes = []; });
  }

  /** Coupe le temps en trois (triolet), ou rassemble le triolet en un seul temps. */
  tuplet() {
    return this.edit(() => {
      const v = this.ownBar().voices[0], B = v.beats, i = this.cur.i, x = B[i], cap = this.cap(this.cur.b);
      if (isGrace(x)) return false;
      if (inTuplet(x)) {
        const [a, z] = group(B, i), n = B.slice(a, z + 1).reduce((q, y) => q + ticks(y, v, cap), 0), d = (4 * Q) / n;
        if (Math.abs(d - Math.round(d)) > 0.01 || Math.log2(Math.round(d)) % 1) throw new EditError('Ce groupe ne peut pas être rassemblé');
        const keep = B.slice(a, z + 1).find((y) => !isRest(y)) || B[a];
        B.splice(a, z - a + 1, { ...keep, automations: B[a].automations || [], duration: Math.round(d), dots: 0, tupletnumerator: -1, tupletdenominator: -1 });
        this.cur.i = a; return true;
      }
      const have = ticks(x, v, cap), d = (4 * Q) / have;
      if (Math.log2(d) % 1 || d > 32) throw new EditError('Un triolet se fait sur une durée simple (blanche, noire, croche…), sans point');
      const p = { duration: d * 2, dots: 0, tupletnumerator: 3, tupletdenominator: 2 };
      B.splice(i, 1, { ...x, ...p }, { ...rest(4), ...p }, { ...rest(4), ...p });
      return true;
    });
  }

  /** Temps précédent : [mesure, rang] ou null. */
  prevOf(b = this.cur.b, i = this.cur.i) { return i > 0 ? [b, i - 1] : b > 0 ? [b - 1, this.beats(b - 1).length - 1] : null; }

  /** Effets sur la note du curseur (ou toutes celles du temps). */
  effect(k, val, dur = 4, dots = 0) {
    if (k === 'tie') return this.tie(dur, dots);
    if (isRest(this.beat())) throw new EditError('Pose d’abord une note');
    return this.edit(() => {
      const x = this.ownBar().voices[0].beats[this.cur.i], one = x.notes.find((n) => !this.isDrums() && n.string === this.cur.s), N = one ? [one] : x.notes;
      if (k === 'up' || k === 'down') { const w = k === 'up' ? 1 : 2; x.pickstroke = x.pickstroke === w ? 0 : w; return; }
      const F = { hammer: ['ishammerpullorigin', true, false], palm: ['ispalmmute', true, false], vib: ['vibrato', 1, 0], dead: ['isdead', true, false], ghost: ['isghost', true, false], ring: ['isletring', true, false], stac: ['isstaccato', true, false], accent: ['accentuated', 1, 0], slide: ['slideouttype', 1, 0], harm: ['harmonictype', 1, 0] }[k];
      if (F) {
        const on = N.every((n) => (n[F[0]] || F[2]) === F[1]);
        for (const n of N) { n[F[0]] = on ? F[2] : F[1]; if (k === 'harm') n.harmonicvalue = on ? 0 : n.fret; }
      } else if (k === 'bend') {
        const P = { half: [2, [[0, 0], [60, 2]]], full: [2, [[0, 0], [60, 4]]], onehalf: [2, [[0, 0], [60, 6]]], two: [2, [[0, 0], [60, 8]]], release: [4, [[0, 0], [30, 4], [60, 0]]] }[val];
        for (const n of N) { if (P) { n.bendtype = P[0]; n.bendpoints = P[1].map(([offset, value]) => ({ offset, value })); } else { n.bendtype = 0; delete n.bendpoints; } }
      } else return false;
    });
  }

  /** Liaison : la note tient depuis le temps précédent (qui doit avoir la même corde). */
  tie(dur, dots) {
    const x = this.beat(), on = this.note(), p = this.prevOf();
    if (this.isDrums()) throw new EditError('Pas de liaison à la batterie');
    if (on?.istiedestination) return this.edit(() => { for (const n of this.ownBar().voices[0].beats[this.cur.i].notes) if (n.string === this.cur.s) n.istiedestination = false; });
    const from = p ? this.beats(p[0])[p[1]].notes || [] : [];
    const src = isRest(x) ? from : from.filter((n) => n.string === this.cur.s);
    if (!src.length) throw new EditError('Rien à tenir : le temps juste avant n’a pas de note sur cette corde');
    return this.edit(() => {
      const v = this.ownBar().voices[0], y = v.beats[this.cur.i];
      if (isRest(y)) this.shape(v, dur, dots);
      for (const n of src) { let m = y.notes.find((q) => q.string === n.string); if (!m) y.notes = [...y.notes, m = { id: this.uid(), string: n.string, dynamics: n.dynamics ?? 5 }]; Object.assign(m, { fret: n.fret, istiedestination: true }); }
    });
  }

  text(s) { return this.edit(() => { this.ownBar().voices[0].beats[this.cur.i].text = s || null; }); }

  // ───────────────────────── déplacement
  go(b, i, s) { Object.assign(this.cur, { b, i, ...(s ? { s } : {}) }); this.clamp(); }
  /** Avance d'un temps ; au bout de la dernière mesure, en ajoute une. */
  right(dur, dots) {
    const c = this.cur;
    // sur un long silence, avancer d'une durée d'écriture (comme si on posait un silence)
    if (dur && isRest(this.beat()) && !inTuplet(this.beat()) && this.canEdit()) {
      const v = this.bar().voices[0], have = ticks(this.beat(), v, this.cap(c.b)), want = rawTicks(dur, dots);
      if (want < have - EPS && v.beats.some((x) => !isRest(x)) ) this.edit(() => { this.shape(this.ownBar().voices[0], dur, dots); });
    }
    if (c.i < this.beats().length - 1) c.i++;
    else if (c.b < this.count - 1) { c.b++; c.i = 0; }
    else { this.insertBars(this.count, 1); c.b = this.count - 1; c.i = 0; }
  }
  left() { const p = this.prevOf(); if (p) [this.cur.b, this.cur.i] = p; }

  // ───────────────────────── mesures
  blankBar(like) {
    const { id: _i, sustainpedals: _s, similemark: _m, ...x } = structuredClone({ ...like, voices: [] });
    return { ...x, id: this.uid(), similemark: 0, sustainpedals: [], barlineleft: 0, barlineright: 0, voices: like.voices.map((_, k) => ({ id: this.uid(), beats: [k ? { ...rest(1), isempty: true } : rest(1)] })) };
  }
  blankMaster(like) { const { section: _s, fermata: _f, ...m } = structuredClone(like); return { ...m, tempoautomations: [], isrepeatstart: false, repeatcount: 0, alternateendings: 0, isanacrusis: false, isdoublebar: false }; }
  /** Applique aux mesures de toutes les pistes (chaque portée). */
  everyStaff(fn) { this.d.tracks.forEach((_, t) => { for (const s of this.ownTrack(t).staves) fn(s, t); }); }

  insertBars(at, n = 1) {
    return this.edit(() => {
      const like = Math.max(0, Math.min(at, this.count) - 1), m = this.d.masterbars[like];
      this.d.masterbars.splice(at, 0, ...Array.from({ length: n }, () => this.blankMaster(m)));
      this.everyStaff((s) => s.bars.splice(at, 0, ...Array.from({ length: n }, () => this.blankBar(s.bars[like]))));
      if (at === 0) this.moveHead(n, 0);
    });
  }
  /** Tempo et instruments de départ : toujours sur la première mesure. */
  moveHead(from, to) {
    const M = this.d.masterbars, a = M[from]; if (!a) return;
    if (!M[to].tempoautomations?.length && a.tempoautomations?.length) { M[to] = { ...M[to], tempoautomations: a.tempoautomations }; if (to < from) M[from] = { ...a, tempoautomations: [] }; }
  }
  deleteBars(a, b) {
    if (b - a + 1 >= this.count) throw new EditError('Il faut garder au moins une mesure');
    return this.edit(() => {
      const M = this.d.masterbars;
      if (a === 0) {
        if (!M[b + 1].tempoautomations?.length) this.moveHead(0, b + 1);
        this.everyStaff((s) => {
          const au = s.bars[0].voices[0]?.beats[0]?.automations; if (!au?.length) return;
          const y = s.bars[b + 1] = structuredClone(s.bars[b + 1]), q = y.voices[0]?.beats[0];
          if (q && !q.automations?.length) q.automations = au;
        });
      }
      M.splice(a, b - a + 1); this.everyStaff((s) => s.bars.splice(a, b - a + 1));
      this.cur.b = Math.min(a, this.count - 1); this.cur.i = 0;
    });
  }
  /** Copie d'une mesure avec de nouveaux numéros. */
  fresh(bar) { const x = structuredClone(bar); x.id = this.uid(); for (const v of x.voices) { v.id = this.uid(); for (const q of v.beats) { q.id = this.uid(); for (const n of q.notes || []) { n.id = this.uid(); unlink(n); } } } return x; }
  /** Répète le passage juste après, sur toutes les pistes. */
  duplicate(a, b) {
    return this.edit(() => {
      const M = this.d.masterbars; M.splice(b + 1, 0, ...M.slice(a, b + 1).map((m) => { const { section: _s, ...x } = structuredClone(m); return { ...x, tempoautomations: a === 0 ? [] : x.tempoautomations }; }));
      this.everyStaff((s) => s.bars.splice(b + 1, 0, ...s.bars.slice(a, b + 1).map((x) => this.fresh(x))));
      this.cur.b = b + 1; this.cur.i = 0;
    });
  }
  copyBars(a, b, t = this.cur.t) { return { drums: this.isDrums(t), strings: this.tuning(t).length, arts: this.track(t).percussionarticulations || [], bars: structuredClone(this.staff(t).bars.slice(a, b + 1).map((x) => x.voices)) }; }
  /** Colle sur la piste du curseur, en remplaçant ; ajoute des mesures s'il en manque. */
  paste(clip) {
    if (clip.drums !== this.isDrums()) throw new EditError(clip.drums ? 'Ces mesures viennent d’une batterie : colle-les sur une batterie' : 'Ces mesures viennent d’un instrument à cordes');
    if (!clip.drums && clip.strings > this.tuning().length) throw new EditError(`Ces mesures utilisent ${clip.strings} cordes, cette piste en a ${this.tuning().length}`);
    return this.edit(() => {
      const c = this.cur, need = c.b + clip.bars.length - this.count;
      if (need > 0) {
        const m = this.d.masterbars[this.count - 1];
        this.d.masterbars.push(...Array.from({ length: need }, () => this.blankMaster(m)));
        this.everyStaff((s) => s.bars.push(...Array.from({ length: need }, () => this.blankBar(s.bars[s.bars.length - 1]))));
      }
      const T = this.ownTrack(c.t), S = T.staves[0];
      clip.bars.forEach((voices, k) => {
        const old = S.bars[c.b + k], x = this.fresh({ ...old, voices }), keep = old.voices[0]?.beats[0]?.automations;
        if (clip.drums) for (const v of x.voices) for (const q of v.beats) for (const n of q.notes || []) n.percussionarticulation = this.mapArt(T, clip.arts, n.percussionarticulation);
        for (const v of x.voices) for (const q of v.beats) q.automations = [];
        if (keep?.length && x.voices[0].beats[0]) x.voices[0].beats[0].automations = keep;
        S.bars[c.b + k] = x; this.refit(x, this.cap(c.b + k));
      });
    });
  }
  mapArt(T, arts, k) {
    const num = arts.length ? arts[k]?.outputmidinumber : k, A = T.percussionarticulations || [];
    if (!A.length) return num;
    const j = A.findIndex((a) => a.outputmidinumber === num); if (j >= 0) return j;
    T.percussionarticulations = [...A, arts[k] || A[0]]; return A.length;
  }
  clearBars(a, b) {
    return this.edit(() => {
      const S = this.ownTrack(this.cur.t).staves[0];
      for (let k = a; k <= b; k++) { const au = S.bars[k].voices[0]?.beats[0]?.automations, x = S.bars[k] = this.blankBar(S.bars[k]); if (au?.length) x.voices[0].beats[0].automations = au; }
      this.cur.b = a; this.cur.i = 0;
    });
  }
  /** Met les voix d'une mesure à la bonne longueur : coupe ce qui dépasse, complète en silences. */
  refit(x, cap) {
    x.voices.forEach((v, k) => {
      if (k && v.beats.every((q) => q.isempty)) return;
      const out = []; let p = 0;
      const solo = v.beats.length === 1 && isRest(v.beats[0]) && v.beats[0].duration === 1;
      if (solo) return;
      for (let i = 0; i < v.beats.length && p < cap - EPS;) {
        const [, z] = inTuplet(v.beats[i]) ? group(v.beats, i) : [i, i], U = v.beats.slice(i, z + 1), n = U.reduce((q, y) => q + ticks(y, { beats: [0, 0] }, cap), 0);
        if (p + n <= cap + EPS) { out.push(...U); p += n; } else { if (U.length === 1 && !isRest(U[0])) { const [d, o] = longest(cap - p); out.push({ ...U[0], duration: d, dots: o }); p += rawTicks(d, o); } break; }
        i = z + 1;
      }
      if (p < cap - 2) out.push(...fill(p, cap - p));
      v.beats = out;
    });
  }
  /** Signature à partir de la mesure a, jusqu'au prochain changement. */
  signature(a, num, den) {
    return this.edit(() => {
      const M = this.d.masterbars, o = M[a]; let z = a;
      if (o.timesignaturenumerator === num && o.timesignaturedenominator === den) return false;
      while (z + 1 < M.length && M[z + 1].timesignaturenumerator === o.timesignaturenumerator && M[z + 1].timesignaturedenominator === o.timesignaturedenominator) z++;
      for (let k = a; k <= z; k++) M[k] = { ...M[k], timesignaturenumerator: num, timesignaturedenominator: den, timesignaturecommon: false, isanacrusis: false };
      this.everyStaff((s) => { for (let k = a; k <= z; k++) { s.bars[k] = structuredClone(s.bars[k]); this.refit(s.bars[k], (num * 4 * Q) / den); } });
      return true;
    });
  }
  tempoAt(b = this.cur.b) { for (let k = b; k >= 0; k--) { const a = this.d.masterbars[k].tempoautomations; if (a?.length) return Math.round(a[a.length - 1].value * 100) / 100; } return this.d.tempo || 120; }
  tempo(b, bpm) { return this.edit(() => { this.d.masterbars[b] = { ...this.d.masterbars[b], tempoautomations: [{ islinear: false, type: 0, value: bpm, ratioposition: 0, text: '', isvisible: true }] }; }); }
  section(b, name) { return this.edit(() => { const m = { ...this.d.masterbars[b] }; if (name) m.section = { marker: '', text: name }; else delete m.section; this.d.masterbars[b] = m; }); }
  repeat(a, b, times) {
    return this.edit(() => { const M = this.d.masterbars; if (times > 1) { M[a] = { ...M[a], isrepeatstart: true }; M[b] = { ...M[b], repeatcount: times }; } else for (let k = a; k <= b; k++) M[k] = { ...M[k], isrepeatstart: false, repeatcount: 0, alternateendings: 0 }; });
  }

  // ───────────────────────── pistes
  addTrack(AT, kind, name) {
    const src = blankScore(AT, kind), T = src.tracks[0], B = T.staves[0].bars[0];
    return this.edit(() => {
      const used = new Set(this.d.tracks.flatMap((t) => [t.playbackinfo.primarychannel, t.playbackinfo.secondarychannel]));
      if (!T.staves[0].ispercussion) { const free = [...Array(16).keys()].filter((c) => c !== 9 && !used.has(c)); T.playbackinfo.primarychannel = free[0] ?? 14; T.playbackinfo.secondarychannel = free[1] ?? free[0] ?? 15; }
      T.name = name || T.name; T.shortname = short(T.name);
      const k = KINDS.find((x) => x.id === kind);
      const bars = this.d.masterbars.map((_, i) => { const x = this.blankBar(B); if (i === 0 && k?.prog != null) x.voices[0].beats[0].automations = [{ islinear: false, type: 2, value: k.prog, ratioposition: 0, text: '', isvisible: true }]; return x; });
      T.staves[0].bars = bars; this.d.tracks.push(T);
      Object.assign(this.cur, { t: this.d.tracks.length - 1, i: 0, s: 1 });
    });
  }
  /** Les sons choisis (par rang de piste) suivent quand une piste disparaît. */
  deleteTrack(t) {
    if (this.d.tracks.length < 2) throw new EditError('Il faut garder au moins une piste');
    return this.edit(() => { this.d.tracks.splice(t, 1); this.d.sounds = Object.fromEntries(Object.entries(this.d.sounds || {}).filter(([k]) => +k !== t).map(([k, v]) => [+k > t ? k - 1 : k, v])); this.cur.t = Math.min(this.cur.t > t ? this.cur.t - 1 : this.cur.t, this.d.tracks.length - 1); this.cur.i = 0; });
  }
  renameTrack(t, name) { return this.edit(() => { this.d.tracks[t] = { ...this.d.tracks[t], name, shortname: short(name) }; }); }
  setTuning(t, tunings, capo) {
    const lost = this.tuning(t).length - tunings.length;
    return this.edit(() => {
      const S = this.ownTrack(t).staves[0]; S.stringtuning = { isstandard: false, name: '', tunings }; S.capo = capo;
      // cordes ajoutées ou retirées du côté grave : les cases restent sur les mêmes cordes
      if (lost) S.bars = S.bars.map((b) => { const x = structuredClone(b); for (const v of x.voices) for (const q of v.beats) q.notes = (q.notes || []).map((n) => ({ ...n, string: n.string - lost })).filter((n) => n.string > 0); return x; });
    });
  }

  // ───────────────────────── vers alphaTab
  /** Partition alphaTab ; only : une seule piste (affichage, bien plus rapide). */
  score(AT, only = null) {
    const { sounds: _s, ...d } = this.d, T = only === null ? d.tracks : [d.tracks[only]];
    // les liens par numéro (liaisons, coulés) ne sont gardés que si les deux notes existent encore
    const tracks = T.map((t) => {
      const ids = new Set(); for (const s of t.staves) for (const b of s.bars) for (const v of b.voices) for (const q of v.beats) for (const n of q.notes || []) ids.add(n.id);
      const bad = (n) => 'tieoriginnoteid' in n || 'tiedestinationnoteid' in n || LINKS.some((k) => k in n && !ids.has(n[k]));
      return { ...t, staves: t.staves.map((s) => ({ ...s, bars: s.bars.map((b, i) => ({ ...b, index: i, voices: b.voices.map((v) => (v.beats.some((q) => q.notes?.some(bad)) ? { ...v, beats: v.beats.map((q) => (q.notes?.some(bad) ? { ...q, notes: q.notes.map((n) => (bad(n) ? unlink({ ...n }, ids) : n)) } : q)) } : v)) })) })) };
    });
    const sc = AT.model.JsonConverter.jsObjectToScore({ ...d, tracks }, new AT.Settings());
    return sc;
  }
  /** Fichier Guitar Pro (.gp). Ce format n'a que 4 points par bend : une courbe plus compliquée est ramenée à son dessin principal. */
  file(AT) {
    const sc = this.score(AT);
    for (const t of sc.tracks) for (const st of t.staves) for (const b of st.bars) for (const v of b.voices) for (const q of v.beats) {
      if (q.whammyBarPoints?.length > 4) q.whammyBarPoints = four(q.whammyBarPoints);
      for (const n of q.notes) if (n.bendPoints?.length > 4) n.bendPoints = four(n.bendPoints);
    }
    return new AT.exporter.Gp7Exporter().export(sc, new AT.Settings());
  }
}

/** Départ, sommet (début et fin du palier), arrivée. */
function four(P) {
  const z = P.length - 1; let a = 1; for (let k = 1; k < z; k++) if (Math.abs(P[k].value - P[0].value) > Math.abs(P[a].value - P[0].value)) a = k;
  let b = a; while (b + 1 < z && P[b + 1].value === P[a].value) b++;
  return [P[0], P[a], P[b], P[z]];
}

const LINKS = ['slurdestinationnoteid', 'slideoriginnoteid', 'slidetargetnoteid', 'hammerpulloriginnoteid', 'hammerpulldestinationnoteid', 'slurorigindnoteid', 'sluroriginnoteid'];
/** Les liaisons se retrouvent par corde ; les coulés écrits entre deux notes disparaissent si l'une a disparu. */
function unlink(n, ids = null) { delete n.tieoriginnoteid; delete n.tiedestinationnoteid; for (const k of LINKS) if (k in n && !ids?.has(n[k])) { delete n[k]; if (k.startsWith('slur')) n.isslurdestination = false; } return n; }
